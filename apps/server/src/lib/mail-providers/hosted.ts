/**
 * The hosted mailbox engine (Postgres record, Durable Object store, pooled sending) that every
 * provider hosting mailboxes here shares: Cloudflare Email Routing and AI Inbx today.
 */
import {
  findMailboxesByAddress,
  mailboxStatus,
  reactivateMailbox,
  recordDeliveryProblem,
} from '../cloudflare-mail/mailboxes';
import {
  poolMailboxes,
  postgresSendPool,
  recordSent,
  type PoolId,
  type PoolMailbox,
} from '../usage';
import { getZeroAgent, getZeroSocketAgent, withDb, withFreshDb } from '../server-utils';
import { assertSendable, type HostedMailboxHooks } from '../driver/cloudflare';
import { extraAddresses } from '../cloudflare-mail/extra-addresses';
import { OutgoingMessageType } from '../../routes/agent/types';
import type { ProviderCapabilities } from './types';
import { logError } from '../log-error';
import { envInt } from '../env-values';
import { env } from '../../env';

/** What a hosted mailbox can do, whichever provider sends its mail. */
export const hostedCapabilities = {
  searchSyntax: 'imap',
  categories: 'assigned',
  scheduledRecovery: false,
  pushSubscription: false,
  crossMailboxReplies: true,
  labels: { noun: 'folders', create: true, color: false, open: 'filter' },
  connect: 'hosted',
  reconnect: 'none',
  heldByBusiness: true,
  holds: ['undo', 'later'],
  tagsFolders: true,
  keepsProfile: false,
  recall: true,
} satisfies ProviderCapabilities;

declare module './types' {
  interface ProviderEnv {
    /** Delivery problems (bounces, complaints) before a hosted mailbox stops sending (default 5). */
    HOSTED_SUSPEND_AFTER_PROBLEMS?: string;
    /** Days a counted delivery event's id is kept to ignore a redelivery of it (default 14). */
    HOSTED_DELIVERY_EVENT_RETENTION_DAYS?: string;
    /** Hosted mailboxes' search-field backfill: messages read per pass (default 25). */
    HOSTED_SEARCH_BACKFILL_BATCH?: string;
    /** Least milliseconds between its passes (default 3000). */
    HOSTED_SEARCH_BACKFILL_INTERVAL_MS?: string;
    /** Passes that retry unreadable messages before skipping them (default 3). */
    HOSTED_SEARCH_BACKFILL_ATTEMPTS?: string;
    /** Body characters kept in the keyword index; unset leaves the index off. */
    HOSTED_FULL_TEXT_MAX_CHARS?: string;
  }
}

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

/** The hosted mailboxes among `recipients`, each with the recipient as it was written. */
const hostedAmong = async (recipients: string[]) => {
  const byAddress = new Map(recipients.map((recipient) => [recipient.toLowerCase(), recipient]));
  const mailboxes = await withDb((db) => findMailboxesByAddress(db, [...byAddress.keys()]));
  return mailboxes.map(({ connectionId, address }) => ({
    connectionId,
    recipient: byAddress.get(address)!,
  }));
};

/**
 * The hooks a hosted mailbox (this provider, or any that reuses the hosted engine) runs with:
 * sends count against its business's pool (lib/usage), delivery problems count against it,
 * mail to another hosted mailbox skips the network, and its search backfill is bounded by env.
 */
export const hostedMailboxHooks = (conn: PoolMailbox): HostedMailboxHooks => ({
  readStatus: () => withDb((db) => mailboxStatus(db, conn.id)),
  // Uncached: a deleted address stops sending at once.
  extraAddresses: () => withFreshDb((db) => extraAddresses(db, conn.id)),
  automatedSenders: env.CLOUDFLARE_MAIL_WELCOME_FROM
    ? [env.CLOUDFLARE_MAIL_WELCOME_FROM.toLowerCase()]
    : [],
  searchBackfill: {
    batch: envInt(env.HOSTED_SEARCH_BACKFILL_BATCH, 25),
    intervalMs: envInt(env.HOSTED_SEARCH_BACKFILL_INTERVAL_MS, 3000),
    attempts: envInt(env.HOSTED_SEARCH_BACKFILL_ATTEMPTS, 3),
  },
  fullText: env.HOSTED_FULL_TEXT_MAX_CHARS
    ? { bodyMaxChars: envInt(env.HOSTED_FULL_TEXT_MAX_CHARS, 20000) }
    : undefined,
  sendPool: postgresSendPool(withDb, conn, {
    onChange: tellPool,
    // In the transaction that counts the send: no send is counted once a suspension commits.
    guard: async (tx) => assertSendable(await mailboxStatus(tx, conn.id)),
  }),
  onSent: (recipients, messageId) => recordSent(withDb, conn, recipients, messageId),
  onDeliveryProblem: async (code) => {
    // A suspension concerns only this mailbox: `mailbox:<id>` tells it alone, in a business or not.
    if (await withDb((db) => recordDeliveryProblem(db, conn.id, code)))
      tellPool(`mailbox:${conn.id}`);
  },
  local: {
    deliver: async (recipients, raw) => {
      const mailboxes = await hostedAmong(recipients);
      await Promise.all(
        // Once to a mailbox written to at two of its addresses.
        [...new Set(mailboxes.map(({ connectionId }) => connectionId))].map(async (connectionId) =>
          (await getZeroAgent(connectionId)).deliverMail(raw),
        ),
      );
      return mailboxes.map(({ recipient }) => recipient);
    },
    recipients: async (recipients) =>
      (await hostedAmong(recipients)).map(({ recipient }) => recipient),
  },
});

/** Lifts a hosted mailbox's suspension; its open clients refresh their send status. */
export const reactivateHosted = async (connectionId: string) => {
  const reactivated = await withDb((db) => reactivateMailbox(db, connectionId));
  if (reactivated) tellPool(`mailbox:${connectionId}`);
  return reactivated;
};
