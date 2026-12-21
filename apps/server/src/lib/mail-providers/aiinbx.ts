/**
 * AI Inbx mailboxes (cold email). A hosted mailbox whose mail goes out and comes in through
 * AI Inbx instead of Cloudflare: its record, limits and local delivery are the hosted ones.
 */
import { hostedSettingsFor, findMailboxesByAddress } from '../cloudflare-mail/mailboxes';
import { aiInbxEmailToRaw, AiInbxMailManager, fetchAiInbxEmail } from '../driver/aiinbx';
import { hostedCapabilities, hostedMailboxHooks, reactivateHosted } from './hosted';
import { RATE_LIMIT_SCOPES, tokenAuth, type MailProvider } from './types';
import { connectOrigin, domainList } from '../cloudflare-mail/domains';
import { AIINBX_RESERVED, aiInbxDomainLive } from './aiinbx-domain';
import { aiInbxMailRouter } from '../../trpc/routes/aiinbx-mail';
import { verifyWebhookSignature } from '../webhook-signature';
import { hostedRawPrefix } from '../driver/cloudflare';
import { getZeroAgent, withDb } from '../server-utils';
import { parseJson } from '../parse-json';
import { memberBusiness } from '../teams';
import { envInt } from '../env-values';
import { env } from '../../env';
import { z } from 'zod';

declare module './types' {
  interface ProviderEnv {
    /** AI Inbx API key (`sending` scope) that AI Inbx mailboxes send and read with. */
    AIINBX_API_KEY?: string;
    /** Signing secret (`whsec_…`) of the AI Inbx webhook endpoint posting to /inbound/aiinbx. */
    AIINBX_WEBHOOK_SECRET?: string;
    /** Hosts AI Inbx attachment links may point to (comma-separated; `.suffix` for a family). */
    AIINBX_ATTACHMENT_HOSTS?: string;
    /** Comma-separated AI Inbx domains AI Inbx mailboxes can be created on. */
    AIINBX_MAIL_DOMAINS?: string;
    /** Active custom pace rules the AI Inbx plan allows, named when a new rule is refused. */
    AIINBX_PACING_RULE_LIMIT?: string;
    /** Held mail read per queue snapshot, 1–2000 (default 2000). */
    AIINBX_QUEUE_SAMPLE?: string;
    /** Items per page when listing scheduled mail, rules and opt-outs, 1–100 (default 100). */
    AIINBX_PAGE_SIZE?: string;
    /** Most items one such list returns, across pages (default 1000). */
    AIINBX_LIST_MAX?: string;
    /**
     * Days a held send's reason is kept (default 31: a send is set at most 30 days ahead, so
     * nothing waits longer).
     */
    AIINBX_HELD_RETENTION_DAYS?: string;
  }
}

const aiInbxEvent = z.object({ type: z.string(), data: z.unknown() });
const receivedData = z.object({ email_id: z.string(), delivered_to: z.array(z.string()) });

/** POST /inbound/aiinbx: files each `email.received` in the mailboxes it was delivered to. */
const webhook = async (request: Request) => {
  if (!env.AIINBX_WEBHOOK_SECRET || !env.AIINBX_API_KEY)
    return new Response('AI Inbx is not configured', { status: 503 });
  // The signature covers the exact bytes: verify before parsing.
  const body = await request.text();
  if (
    !(await verifyWebhookSignature(
      env.AIINBX_WEBHOOK_SECRET,
      request.headers.get('AIInbx-Signature'),
      body,
    ))
  )
    return new Response('Unauthorized', { status: 401 });
  const event = parseJson(aiInbxEvent, body);
  if (!event) return new Response('Bad event', { status: 400 });
  if (event.type !== 'email.received') return new Response(null, { status: 204 });
  const received = receivedData.safeParse(event.data);
  if (!received.success) return new Response('Bad event', { status: 400 });
  const mailboxes = await withDb((db) =>
    findMailboxesByAddress(
      db,
      received.data.delivered_to.map((address) => address.toLowerCase()),
      // Only this provider's mailboxes: a hosted one elsewhere at the same address gets nothing.
      aiinbx.id,
    ),
  );
  // Not ours (another product on the same AI Inbx workspace): acknowledge, nothing to file.
  if (!mailboxes.length) return new Response(null, { status: 204 });
  const raw = await aiInbxEmailToRaw(
    await fetchAiInbxEmail(env.AIINBX_API_KEY, received.data.email_id),
    domainList(env.AIINBX_ATTACHMENT_HOSTS),
  );
  // Filing is idempotent, so a retried delivery after a partial failure files nothing twice.
  await Promise.all(
    mailboxes.map(async ({ connectionId }) => (await getZeroAgent(connectionId)).deliverMail(raw)),
  );
  return new Response(null, { status: 204 });
};

export const aiinbx = {
  id: 'aiinbx' as const,
  capabilities: {
    ...hostedCapabilities,
    // Outreach mailboxes are made in the mail-type step, not on the connect screen.
    connect: 'none',
    // What AI Inbx's API offers (docs.aiinbx.com).
    sending: {
      queue: true,
      schedule: { maxDays: 30 },
      sendingHours: true,
      rateLimits: { scopes: [...RATE_LIMIT_SCOPES] },
      attachmentText: true,
      suppressions: true,
    },
  },
  async open(conn, { db, storage }) {
    const apiKey = env.AIINBX_API_KEY;
    if (!apiKey) throw new Error('AIINBX_API_KEY is not set');
    const settings = await hostedSettingsFor(db, conn, hostedMailboxHooks(conn));
    if (!settings) throw new Error('AI Inbx mailbox record is missing');
    const [business] = await memberBusiness(db, { userId: conn.userId, email: conn.email });
    return new AiInbxMailManager({
      auth: await tokenAuth(conn),
      // One space per business (memberBusiness: a domain has one business, a member one row).
      settings: {
        ...settings,
        apiKey,
        spaceKey: business?.id ?? null,
        ruleLimit: envInt(env.AIINBX_PACING_RULE_LIMIT, 0) || undefined,
        limits: {
          queueSample: envInt(env.AIINBX_QUEUE_SAMPLE, 2000, { max: 2000 }),
          pageSize: envInt(env.AIINBX_PAGE_SIZE, 100, { max: 100 }),
          maxItems: envInt(env.AIINBX_LIST_MAX, 1000),
          heldDays: envInt(env.AIINBX_HELD_RETENTION_DAYS, 31),
        },
      },
      storage,
    });
  },
  // Outreach mailboxes are opened on a domain brought through connect, with AI Inbx's records.
  available: (env) => !!env.AIINBX_API_KEY && !!env.CLOUDFLARE_DNS_TOKEN && !!connectOrigin(env),
  stores: (conn) => [hostedRawPrefix(conn.id)],
  reactivate: reactivateHosted,
  domainConnect: { reserved: AIINBX_RESERVED, live: aiInbxDomainLive },
  inbound: { webhook },
  setup: aiInbxMailRouter,
} satisfies MailProvider;
