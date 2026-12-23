import {
  addressRuleSchema,
  domainSetup,
  dropSetups,
  RESERVED_RECORDS,
} from '../cloudflare-mail/domains';
import { hostedCapabilities, hostedMailboxHooks, reactivateHosted, tellPool } from './hosted';
import { cloudflareDomainLive, connectWebhook } from '../cloudflare-mail/connect-webhook';
import { handleSendingEvent, sendingEventSchema } from '../cloudflare-mail/events';
import { CloudflareMailManager, hostedRawPrefix } from '../driver/cloudflare';
import { cloudflareMailRouter } from '../../trpc/routes/cloudflare-mail';
import { getZeroAgent, withDb, withFreshDb } from '../server-utils';
import { hostedSettingsFor } from '../cloudflare-mail/mailboxes';
import { handleInboundEmail } from '../cloudflare-mail/inbound';
import { openMailbox } from '../cloudflare-mail/open-mailbox';
import { tokenAuth, type MailProvider } from './types';
import { logError } from '../log-error';
import { env } from '../../env';

declare module './types' {
  interface ProviderEnv {
    /** The queue Email Sending's event subscription delivers to, e.g. `zero-mail-sending-events-dev`. */
    CLOUDFLARE_SENDING_EVENTS_QUEUE?: string;
    /**
     * Account token with Queues Write only: finds that queue and subscribes each customer
     * domain's bounces and complaints to it (enableHostedMail).
     */
    CLOUDFLARE_SENDING_EVENTS_TOKEN?: string;
    /** Local parts no user may take on a shared domain, comma-separated (default: role addresses). */
    CLOUDFLARE_MAIL_RESERVED_LOCAL_PARTS?: string;
  }
}

/** Email Sending's delivery events (bounces, complaints) for hosted mailboxes. */
const sendingEvents = async (batch: MessageBatch<unknown>) => {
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
        await handleSendingEvent(db, event.data, {
          deliver: async (id, raw) => (await getZeroAgent(id)).deliverMail(raw),
          // Its open clients refresh their send status, as on a usage change.
          onSuspended: (id) => tellPool(`mailbox:${id}`),
        });
      } catch (error) {
        logError('sending-events', error);
        msg.retry();
      }
    }
  });
};

export const cloudflare = {
  id: 'cloudflare' as const,
  capabilities: hostedCapabilities,
  async open(conn, { db, storage }) {
    const settings = await hostedSettingsFor(
      db,
      conn,
      hostedMailboxHooks({ ...conn, providerId: cloudflare.id }),
    );
    if (!settings) throw new Error('Cloudflare mailbox record is missing');
    return new CloudflareMailManager({ auth: await tokenAuth(conn), settings, storage });
  },
  openMailbox: (input) => openMailbox(withDb, env, input),
  takesAddresses: async (db, domain) => {
    const setup = domainSetup(db, env);
    const status = await setup.status(domain);
    if (status?.state !== 'live' || status.shared) return false;
    // shortcut: no routes for extra addresses, so none where each needs its own (a mail subdomain);
    // call registerAddress and unregisterAddress for them when a customer there asks.
    return !(await setup.addressRule(`any@${domain}`)).needed;
  },
  addressRoute: (address) => withFreshDb((db) => domainSetup(db, env).addressRule(address)),
  unregisterAddress: (address, route) =>
    withDb((db) => domainSetup(db, env).unregisterAddress(address, addressRuleSchema.parse(route))),
  dropDomains: dropSetups,
  stores: (conn) => [hostedRawPrefix(conn.id)],
  reactivate: reactivateHosted,
  domainConnect: { reserved: RESERVED_RECORDS, live: cloudflareDomainLive },
  inbound: {
    email: handleInboundEmail,
    queue: {
      get names() {
        return env.CLOUDFLARE_SENDING_EVENTS_QUEUE ? [env.CLOUDFLARE_SENDING_EVENTS_QUEUE] : [];
      },
      consume: sendingEvents,
    },
    // connect's webhook: every mail type's domain setup, by the type its session was started for.
    webhook: (request, ctx) =>
      connectWebhook(request, {
        env,
        withDb,
        later: (work) => ctx.waitUntil(work),
        findProvider: ctx.findProvider,
      }),
  },
  setup: cloudflareMailRouter,
} satisfies MailProvider;
