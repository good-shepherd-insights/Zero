import {
  cloudflareSettingsFor,
  findMailboxesByAddress,
  recordDeliveryProblem,
} from '../cloudflare-mail/mailboxes';
import { CloudflareMailManager, type CloudflareMailboxSettings } from '../driver/cloudflare';
import type { SendPool } from '../usage';
import { cloudflareMailRouter } from '../../trpc/routes/cloudflare-mail';
import { handleInboundEmail } from '../cloudflare-mail/inbound';
import { connectWebhook } from '../cloudflare-mail/connect-webhook';
import { openMailbox } from '../cloudflare-mail/open-mailbox';
import { tokenAuth, type MailProvider } from './types';
import { getZeroAgent, getZeroSocketAgent, withDb } from '../server-utils';
import { OutgoingMessageType } from '../../routes/agent/types';
import { poolMailboxes, postgresSendPool } from '../usage';
import { env } from '../../env';

/**
 * The hooks a hosted mailbox (this provider, or any that reuses the hosted engine) sends with:
 * sends count against its business's pool (lib/usage), delivery problems count against it, and
 * mail to another hosted mailbox skips the network.
 */
/** The mailbox's send pool, telling everyone who draws from it (their home meters) of each send. */
const livePool = (conn: { id: string; email: string }): SendPool => {
  const pool = postgresSendPool(withDb, conn);
  const tell = async () => {
    const ids = await withDb((db) => poolMailboxes(db, conn));
    await Promise.allSettled(
      ids.map(async (id) =>
        (await getZeroSocketAgent(id)).broadcastChatMessage({ type: OutgoingMessageType.Mail_Usage }),
      ),
    );
  };
  // Not awaited, so the send doesn't wait on it; a failed notice only leaves meters stale until
  // their next refresh.
  const notify = () => void tell().catch((error) => console.warn('[usage] notice failed', String(error)));
  return {
    usage: pool.usage,
    release: async (recipients, countedAt) => {
      await pool.release(recipients, countedAt);
      notify();
    },
    reserve: async (recipients) => {
      const over = await pool.reserve(recipients);
      if (!over) notify();
      return over;
    },
  };
};

export const hostedMailboxHooks = (conn: {
  id: string;
  email: string;
}): Pick<CloudflareMailboxSettings, 'onDeliveryProblem' | 'deliverLocally' | 'sendPool'> => ({
  sendPool: livePool(conn),
  onDeliveryProblem: (code) => withDb((db) => recordDeliveryProblem(db, conn.id, code)),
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
  },
  async open(conn, { db, storage }) {
    const settings = await cloudflareSettingsFor(db, conn, hostedMailboxHooks(conn));
    if (!settings) throw new Error('Cloudflare mailbox record is missing');
    return new CloudflareMailManager({ auth: tokenAuth(conn), settings, storage });
  },
  openMailbox: (input) => openMailbox(withDb, env, input),
  inbound: {
    email: handleInboundEmail,
    webhook: (request, env, ctx) =>
      connectWebhook(request, env, withDb, ctx.auth, (work) => ctx.waitUntil(work)),
  },
  setup: cloudflareMailRouter,
} satisfies MailProvider;
