import {
  cloudflareSettingsFor,
  findMailboxesByAddress,
  recordDeliveryProblem,
} from '../cloudflare-mail/mailboxes';
import { CloudflareMailManager, type CloudflareMailboxSettings } from '../driver/cloudflare';
import { cloudflareMailRouter } from '../../trpc/routes/cloudflare-mail';
import { handleInboundEmail } from '../cloudflare-mail/inbound';
import { connectWebhook } from '../cloudflare-mail/connect-webhook';
import { tokenAuth, type MailProvider } from './types';
import { getZeroAgent } from '../server-utils';
import { createDb, type DB } from '../../db';
import { env } from '../../env';

export const withDb = async <T>(run: (db: DB) => Promise<T>) => {
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  try {
    return await run(db);
  } finally {
    await conn.end();
  }
};

/**
 * The hooks a hosted mailbox (this provider, or any that reuses the hosted engine) sends with:
 * delivery problems count against it, and mail to another hosted mailbox skips the network.
 */
export const hostedMailboxHooks = (
  connectionId: string,
): Pick<CloudflareMailboxSettings, 'onDeliveryProblem' | 'deliverLocally'> => ({
  onDeliveryProblem: (code) => withDb((db) => recordDeliveryProblem(db, connectionId, code)),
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
  },
  async open(conn, { db, storage }) {
    const settings = await cloudflareSettingsFor(db, conn, hostedMailboxHooks(conn.id));
    if (!settings) throw new Error('Cloudflare mailbox record is missing');
    return new CloudflareMailManager({ auth: tokenAuth(conn), settings, storage });
  },
  inbound: {
    email: handleInboundEmail,
    webhook: (request, env, ctx) => connectWebhook(request, env, withDb, (work) => ctx.waitUntil(work)),
  },
  setup: cloudflareMailRouter,
} satisfies MailProvider;
