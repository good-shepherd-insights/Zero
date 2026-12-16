import {
  cloudflareSettingsFor,
  findMailboxesByAddress,
  mailboxStatus,
  reactivateMailbox,
  recordDeliveryProblem,
} from '../cloudflare-mail/mailboxes';
import {
  assertSendable,
  CloudflareMailManager,
  type HostedMailboxHooks,
} from '../driver/cloudflare';
import { poolMailboxes, postgresSendPool, type PoolId, type PoolMailbox } from '../usage';
import { handleSendingEvent, sendingEventSchema } from '../cloudflare-mail/events';
import { getZeroAgent, getZeroSocketAgent, withDb } from '../server-utils';
import { cloudflareMailRouter } from '../../trpc/routes/cloudflare-mail';
import { connectWebhook } from '../cloudflare-mail/connect-webhook';
import { handleInboundEmail } from '../cloudflare-mail/inbound';
import { OutgoingMessageType } from '../../routes/agent/types';
import { openMailbox } from '../cloudflare-mail/open-mailbox';
import { tokenAuth, type MailProvider } from './types';
import { logError } from '../log-error';
import { env } from '../../env';

declare module './types' {
  interface ProviderEnv {
    /** Hosted mailboxes' search-field backfill: messages read per pass (default 25). */
    HOSTED_SEARCH_BACKFILL_BATCH?: string;
    /** Least milliseconds between its passes (default 3000). */
    HOSTED_SEARCH_BACKFILL_INTERVAL_MS?: string;
    /** Passes that retry unreadable messages before skipping them (default 3). */
    HOSTED_SEARCH_BACKFILL_ATTEMPTS?: string;
  }
}

/** A positive whole number from the env, or `fallback` when it is unset or not one. */
const positiveInt = (value: string | undefined, fallback: number) => {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : fallback;
};

/**
 * Tells every mailbox drawing from `pool` (their home meters) that its usage changed. Not awaited
 * by the send; a failed notice only leaves meters stale until their next refresh. The message
 * carries nothing but its type, so no mailbox learns anything from it but that the pool moved.
 */
export const tellPool = (pool: PoolId) =>
  void withDb((db) => poolMailboxes(db, pool))
    .then((ids) =>
      Promise.allSettled(
        ids.map(async (id) =>
          (await getZeroSocketAgent(id)).broadcastChatMessage({
            type: OutgoingMessageType.Mail_Usage,
          }),
        ),
      ),
    )
    .catch((error) => logError('usage notice', error, undefined, { level: 'warn' }));

/**
 * The hooks a hosted mailbox (this provider, or any that reuses the hosted engine) runs with:
 * sends count against its business's pool (lib/usage), delivery problems count against it,
 * mail to another hosted mailbox skips the network, and its search backfill is bounded by env.
 */
export const hostedMailboxHooks = (conn: PoolMailbox): HostedMailboxHooks => ({
  readStatus: () => withDb((db) => mailboxStatus(db, conn.id)),
  searchBackfill: {
    batch: positiveInt(env.HOSTED_SEARCH_BACKFILL_BATCH, 25),
    intervalMs: positiveInt(env.HOSTED_SEARCH_BACKFILL_INTERVAL_MS, 3000),
    attempts: positiveInt(env.HOSTED_SEARCH_BACKFILL_ATTEMPTS, 3),
  },
  sendPool: postgresSendPool(withDb, conn, {
    onChange: tellPool,
    // In the transaction that counts the send: no send is counted once a suspension commits.
    guard: async (tx) => assertSendable(await mailboxStatus(tx, conn.id)),
  }),
  onDeliveryProblem: async (code) => {
    // A suspension concerns only this mailbox: `mailbox:<id>` tells it alone, in a business or not.
    if (await withDb((db) => recordDeliveryProblem(db, conn.id, code)))
      tellPool(`mailbox:${conn.id}`);
  },
  deliverLocally: async (recipients, raw) => {
    const byAddress = new Map(recipients.map((recipient) => [recipient.toLowerCase(), recipient]));
    const mailboxes = await withDb((db) => findMailboxesByAddress(db, [...byAddress.keys()]));
    await Promise.all(
      mailboxes.map(async ({ connectionId }) =>
        (await getZeroAgent(connectionId)).deliverMail(raw),
      ),
    );
    return mailboxes.map(({ address }) => byAddress.get(address)!);
  },
});

/** Lifts a hosted mailbox's suspension; its open clients refresh their send status. */
export const reactivateHosted = async (connectionId: string) => {
  const reactivated = await withDb((db) => reactivateMailbox(db, connectionId));
  if (reactivated) tellPool(`mailbox:${connectionId}`);
  return reactivated;
};

/** Email Sending's delivery events (bounces, complaints) for hosted mailboxes. */
const sendingEvents = async (batch: MessageBatch<unknown>) => {
  if (!batch.queue.includes('sending-events')) return false;
  // shortcut: events are not deduplicated by payload.eventId; store seen ids if repeats show up.
  await withDb(async (db) => {
    for (const msg of batch.messages) {
      const event = sendingEventSchema.safeParse(msg.body);
      if (!event.success) {
        // Not an event this understands: retrying would never help.
        console.warn('[sending-events] dropped a message that is not a sending event');
        msg.ack();
        continue;
      }
      try {
        // Its open clients refresh their send status, as on a usage change.
        await handleSendingEvent(db, event.data, (id) => tellPool(`mailbox:${id}`));
      } catch (error) {
        logError('sending-events', error);
        msg.retry();
      }
    }
  });
  return true;
};

export const cloudflare = {
  id: 'cloudflare' as const,
  capabilities: {
    searchSyntax: 'imap',
    categories: 'assigned',
    scheduledRecovery: false,
    pushSubscription: false,
    crossMailboxReplies: true,
    labels: { noun: 'folders', create: false, open: 'filter' },
    reconnect: 'none',
    heldByBusiness: true,
    sendingSettings: false,
  },
  async open(conn, { db, storage }) {
    const settings = await cloudflareSettingsFor(db, conn, hostedMailboxHooks(conn));
    if (!settings) throw new Error('Cloudflare mailbox record is missing');
    return new CloudflareMailManager({ auth: tokenAuth(conn), settings, storage });
  },
  openMailbox: (input) => openMailbox(withDb, env, input),
  reactivate: reactivateHosted,
  inbound: {
    email: handleInboundEmail,
    queue: sendingEvents,
    webhook: (request, env, ctx) =>
      connectWebhook(request, env, withDb, ctx.auth, (work) => ctx.waitUntil(work)),
  },
  setup: cloudflareMailRouter,
} satisfies MailProvider;
