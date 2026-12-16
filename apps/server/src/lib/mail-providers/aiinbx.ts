/**
 * AI Inbx mailboxes (cold email). A hosted mailbox whose mail goes out and comes in through
 * AI Inbx instead of Cloudflare: its record, limits and local delivery are the hosted ones.
 */
import {
  aiInbxEmailToRaw,
  AiInbxMailManager,
  fetchAiInbxEmail,
  verifyAiInbxSignature,
} from '../driver/aiinbx';
import { cloudflareSettingsFor, findMailboxesByAddress } from '../cloudflare-mail/mailboxes';
import { hostedCapabilities, hostedMailboxHooks, reactivateHosted } from './hosted';
import { aiInbxMailRouter } from '../../trpc/routes/aiinbx-mail';
import { env as workerEnv, type ZeroEnv } from '../../env';
import { getZeroAgent, withDb } from '../server-utils';
import { tokenAuth, type MailProvider } from './types';
import { memberBusiness } from '../teams';

declare module './types' {
  interface ProviderEnv {
    /** AI Inbx API key (`sending` scope) that AI Inbx mailboxes send and read with. */
    AIINBX_API_KEY?: string;
    /** Signing secret (`whsec_…`) of the AI Inbx webhook endpoint posting to /inbound/aiinbx. */
    AIINBX_WEBHOOK_SECRET?: string;
    /** Comma-separated AI Inbx domains AI Inbx mailboxes can be created on. */
    AIINBX_MAIL_DOMAINS?: string;
    /** AI Inbx mailboxes the outreach plan allows (lib/usage); unset or invalid: none. */
    AIINBX_OUTREACH_MAILBOXES?: string;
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

/** A whole number from the env within 1..max, else `fallback`. */
const countIn = (value: string | undefined, fallback: number, max = Infinity) => {
  const number = Number(value);
  return Number.isInteger(number) && number >= 1 && number <= max ? number : fallback;
};

/** POST /inbound/aiinbx: files each `email.received` in the mailboxes it was delivered to. */
const webhook = async (request: Request, env: ZeroEnv) => {
  if (!env.AIINBX_WEBHOOK_SECRET || !env.AIINBX_API_KEY)
    return new Response('AI Inbx is not configured', { status: 503 });
  // The signature covers the exact bytes: verify before parsing.
  const body = await request.text();
  if (
    !(await verifyAiInbxSignature(
      env.AIINBX_WEBHOOK_SECRET,
      request.headers.get('AIInbx-Signature'),
      body,
    ))
  )
    return new Response('Invalid signature', { status: 400 });
  const event = JSON.parse(body) as {
    type: string;
    data: { email_id: string; delivered_to: string[] };
  };
  if (event.type !== 'email.received') return new Response(null, { status: 204 });
  const mailboxes = await withDb((db) =>
    findMailboxesByAddress(
      db,
      event.data.delivered_to.map((address) => address.toLowerCase()),
      // Only this provider's mailboxes: a hosted one elsewhere at the same address gets nothing.
      aiinbx.id,
    ),
  );
  // Not ours (another product on the same AI Inbx workspace): acknowledge, nothing to file.
  if (!mailboxes.length) return new Response(null, { status: 204 });
  const raw = await aiInbxEmailToRaw(
    await fetchAiInbxEmail(env.AIINBX_API_KEY, event.data.email_id),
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
    // What AI Inbx's API offers (docs.aiinbx.com); warm-up is a schedule we would run, not built.
    sending: {
      queue: true,
      schedule: { maxDays: 30 },
      sendingHours: true,
      rateLimits: { scopes: ['rule', 'from_address', 'from_domain', 'to_address', 'to_domain'] },
      attachmentText: true,
      suppressions: true,
      warmup: false,
    },
  },
  async open(conn, { db, storage }) {
    const apiKey = workerEnv.AIINBX_API_KEY;
    if (!apiKey) throw new Error('AIINBX_API_KEY is not set');
    const settings = await cloudflareSettingsFor(db, conn, hostedMailboxHooks(conn));
    if (!settings) throw new Error('AI Inbx mailbox record is missing');
    const [business] = await memberBusiness(db, { userId: conn.userId, email: conn.email });
    return new AiInbxMailManager({
      auth: tokenAuth(conn),
      // One space per business (memberBusiness: a domain has one business, a member one row).
      settings: {
        ...settings,
        apiKey,
        spaceKey: business?.id ?? null,
        ruleLimit: countIn(workerEnv.AIINBX_PACING_RULE_LIMIT, 0) || undefined,
        limits: {
          queueSample: countIn(workerEnv.AIINBX_QUEUE_SAMPLE, 2000, 2000),
          pageSize: countIn(workerEnv.AIINBX_PAGE_SIZE, 100, 100),
          maxItems: countIn(workerEnv.AIINBX_LIST_MAX, 1000),
          heldDays: countIn(workerEnv.AIINBX_HELD_RETENTION_DAYS, 31),
        },
      },
      storage,
    });
  },
  reactivate: reactivateHosted,
  inbound: { webhook },
  setup: aiInbxMailRouter,
} satisfies MailProvider;
