/**
 * AI Inbx mailboxes (cold email). A hosted mailbox whose mail goes out and comes in through
 * AI Inbx instead of Cloudflare: its record, limits and local delivery are the hosted ones.
 */
import {
  RATE_LIMIT_SCOPES,
  tokenAuth,
  type Connection,
  type MailboxHost,
  type MailProvider,
} from './types';
import {
  aiInbxEmailToRaw,
  AiInbxMailManager,
  aiInbxOptOuts,
  fetchAiInbxEmail,
} from '../driver/aiinbx';
import { hostedSettingsFor, findMailboxesByAddress } from '../cloudflare-mail/mailboxes';
import { hostedCapabilities, hostedMailboxHooks, reactivateHosted } from './hosted';
import { connectOrigin, domainList } from '../cloudflare-mail/domains';
import { AIINBX_RESERVED, aiInbxDomainLive } from './aiinbx-domain';
import { aiInbxMailRouter } from '../../trpc/routes/aiinbx-mail';
import { bounceNotice } from '../cloudflare-mail/bounce-notice';
import { verifyWebhookSignature } from '../webhook-signature';
import { hostedRawPrefix } from '../driver/cloudflare';
import { getZeroAgent, withDb } from '../server-utils';
import { logOutreachFacts } from './aiinbx-facts';
import { MailSendError } from '../driver/types';
import type { MailProviderId } from './ids';
import { linkEvent } from './aiinbx-links';
import { parseJson } from '../parse-json';
import { memberBusiness } from '../teams';
import { logError } from '../log-error';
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
    /** Held mail read per queue snapshot, 1–2000 (default 2000). */
    AIINBX_QUEUE_SAMPLE?: string;
    /** Items per page when listing scheduled mail and rules, 1–100 (default 100). */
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

const aiInbxEvent = z.looseObject({ type: z.string(), data: z.unknown() });
const receivedData = z.object({ email_id: z.string(), delivered_to: z.array(z.string()) });
const bouncedEvent = z.object({
  /** Stable across AI Inbx's retries: the notice's Message-ID, so a retry files nothing twice. */
  id: z.string(),
  created_at: z.string().optional(),
  data: z.object({
    email_id: z.string(),
    mailbox_id: z.string().nullable(),
    recipients: z.array(z.string()),
    permanent: z.boolean(),
    message_id: z.string(),
  }),
});

/**
 * `email.bounced`: the outreach mailbox that sent it gets the notice a business mailbox gets. It
 * only tells: AI Inbx suppresses a dead address itself, and copyOptOuts brings that to our list. A
 * linked Gmail or Outlook gets its own provider's bounce email, so nothing is filed for it.
 */
const bounced = async (apiKey: string, raw: unknown) => {
  const event = bouncedEvent.safeParse(raw);
  if (!event.success) return new Response('Bad event', { status: 400 });
  const { id, created_at, data } = event.data;
  if (data.mailbox_id) return new Response(null, { status: 204 });
  const email = await fetchAiInbxEmail(apiKey, data.email_id).catch((error: unknown) => {
    // Gone for good: a 5xx would only have AI Inbx retry it for a day.
    if (error instanceof MailSendError && error.status === 404) return null;
    throw error;
  });
  if (!email) {
    console.warn('[aiinbx] bounced email is gone', { id });
    return new Response(null, { status: 204 });
  }
  const sender = email.from.address.toLowerCase();
  const mailboxes = await withDb((db) => findMailboxesByAddress(db, [sender], aiinbx.id));
  // No reason line: AI Inbx gives a code (`5.1.1`), not the other server's words.
  const notice = bounceNotice({
    id,
    messageId: data.message_id,
    sender,
    recipient: data.recipients.join(', '),
    subject: email.subject,
    type: data.permanent ? 'hard' : 'soft',
    at: created_at,
  });
  await Promise.all(
    mailboxes.map(async ({ connectionId }) =>
      (await getZeroAgent(connectionId)).deliverMail(notice),
    ),
  );
  return new Response(null, { status: 204 });
};

/**
 * POST /inbound/aiinbx: files each `email.received` in the mailboxes it was delivered to, and
 * hands events about linked accounts to ./aiinbx-links.
 */
const webhook = async (request: Request, ctx: { waitUntil(work: Promise<unknown>): void }) => {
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
  const handled = await linkEvent(env.AIINBX_API_KEY, event, (work) => ctx.waitUntil(work));
  if (handled) return handled;
  if (event.type === 'email.bounced') return bounced(env.AIINBX_API_KEY, event);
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

/** Opens an AI Inbx mailbox; a `linked` account's space is that of who pays for it. */
export const openAiInbx = async (
  conn: Connection,
  { db, storage }: MailboxHost,
  { providerId, linked }: { providerId: MailProviderId; linked?: { payerId: string | null } },
) => {
  const apiKey = env.AIINBX_API_KEY;
  if (!apiKey) throw new Error('AIINBX_API_KEY is not set');
  const hooks = hostedMailboxHooks({ ...conn, providerId, ...linked });
  const settings = await hostedSettingsFor(db, conn, hooks);
  if (!settings) throw new Error('AI Inbx mailbox record is missing');
  const spaceKey = linked
    ? linked.payerId
    : (await memberBusiness(db, { userId: conn.userId, email: conn.email }))[0]?.id;
  return new AiInbxMailManager({
    auth: await tokenAuth(conn),
    // One space per business (memberBusiness: a domain has one business, a member one row).
    settings: {
      ...settings,
      apiKey,
      spaceKey: spaceKey ?? null,
      linked: !!linked,
      limits: {
        queueSample: envInt(env.AIINBX_QUEUE_SAMPLE, 2000, { max: 2000 }),
        pageSize: envInt(env.AIINBX_PAGE_SIZE, 100, { max: 100 }),
        maxItems: envInt(env.AIINBX_LIST_MAX, 1000),
        heldDays: envInt(env.AIINBX_HELD_RETENTION_DAYS, 31),
      },
    },
    storage,
  });
};

export const aiinbx = {
  id: 'aiinbx' as const,
  capabilities: {
    ...hostedCapabilities,
    // It keeps mail for later itself (`schedule` below).
    holds: ['undo'],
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
  open: (conn, host) => openAiInbx(conn, host, { providerId: 'aiinbx' }),
  // Outreach mailboxes are opened on a domain brought through connect, with AI Inbx's records.
  available: (env) => !!env.AIINBX_API_KEY && !!env.CLOUDFLARE_DNS_TOKEN && !!connectOrigin(env),
  stores: (conn) => [hostedRawPrefix(conn.id)],
  reactivate: reactivateHosted,
  // One workspace holds linked accounts too, so this reads theirs as well.
  async optOuts(organizationId) {
    const apiKey = env.AIINBX_API_KEY;
    if (!apiKey) return [];
    if (!organizationId)
      await logOutreachFacts(apiKey).catch((error: unknown) =>
        logError('aiinbx outreach facts', error, undefined, { level: 'warn' }),
      );
    return aiInbxOptOuts(apiKey, organizationId);
  },
  domainConnect: { reserved: AIINBX_RESERVED, live: aiInbxDomainLive },
  inbound: { webhook },
  setup: aiInbxMailRouter,
} satisfies MailProvider;
