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
  }
}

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
      // One space per business; a mailbox with none (its owner left) keeps a space of its own.
      settings: { ...settings, apiKey, spaceKey: business?.id ?? `user:${conn.userId}` },
      storage,
    });
  },
  reactivate: reactivateHosted,
  inbound: { webhook },
  setup: aiInbxMailRouter,
} satisfies MailProvider;
