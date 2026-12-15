/**
 * POST /inbound/cloudflare: the connect service reports a customer domain live (its zone is
 * now in our Cloudflare account). Turns on Email Routing to this worker and Email Sending for
 * the domain, marks it live, and opens the owner's first mailbox on it. A non-2xx reply makes
 * connect retry; each step picks up where a failed attempt stopped.
 */
import { cloudflareMailbox, cloudflareMailDomain, user } from '../../db/schema';
import { normalizeDomain } from './domains';
import { MailboxTakenError } from './mailboxes';
import { openMailbox } from './open-mailbox';
import { attachDomain } from '../teams';
import type { Auth } from '../auth';
import type { ZeroEnv } from '../../env';
import type { DB } from '../../db';
import { eq } from 'drizzle-orm';

export interface ConnectEvent {
  type: 'domain.live' | 'domain.stalled' | 'domain.expired';
  /** `reference` is the owning user's id (see ConnectDomainSetup). */
  session: { id: string; domain: string; reference?: string; zone?: { host: string; id: string } };
}

const hex = (buffer: ArrayBuffer) =>
  [...new Uint8Array(buffer)].map((b) => b.toString(16).padStart(2, '0')).join('');

/** Checks `connect-signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">` (same as connect's SDK). */
export const verifyConnectSignature = async (
  secret: string,
  header: string | null,
  body: string,
) => {
  const parts = Object.fromEntries(
    (header ?? '').split(',').map((p) => p.split('=') as [string, string]),
  );
  const t = Number(parts.t);
  if (!t || !parts.v1 || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const expected = hex(
    await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`)),
  );
  let diff = expected.length ^ parts.v1.length;
  for (let i = 0; i < expected.length; i++)
    diff |= expected.charCodeAt(i) ^ (parts.v1.charCodeAt(i) || 0);
  return diff === 0;
};

const cloudflareApi = async <T>(token: string, path: string, init?: RequestInit) => {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    // connect gives up on the webhook after 10 s and retries; don't outlive that.
    signal: AbortSignal.timeout(8_000),
  });
  const body = (await response.json()) as { success: boolean; result: T; errors: unknown };
  if (!body.success) throw new Error(`Cloudflare ${path}: ${JSON.stringify(body.errors)}`);
  return body.result;
};

/**
 * Email Routing (catch-all to this worker) and Email Sending for a customer zone. Each step
 * checks first, so a retry after a partial run finishes the rest.
 */
export const enableHostedMail = async (env: ZeroEnv, zoneId: string, domain: string) => {
  const token = env.CLOUDFLARE_MAIL_ROUTING_TOKEN;
  if (!token || !env.CLOUDFLARE_MAIL_WORKER)
    throw new Error('Mail routing is not configured (CLOUDFLARE_MAIL_ROUTING_TOKEN / _WORKER)');
  const zone = `/zones/${zoneId}/email`;
  const routing = await cloudflareApi<{ enabled: boolean }>(token, `${zone}/routing`);
  // Adds and locks the MX and SPF records. No `name`: that field is for a subdomain and
  // Cloudflare refuses the apex with error 2007.
  if (!routing.enabled) await cloudflareApi(token, `${zone}/routing/dns`, { method: 'POST', body: '{}' });
  await cloudflareApi(token, `${zone}/routing/rules/catch_all`, {
    method: 'PUT',
    body: JSON.stringify({
      enabled: true,
      matchers: [{ type: 'all' }],
      actions: [{ type: 'worker', value: [env.CLOUDFLARE_MAIL_WORKER] }],
    }),
  });
  const sending = await cloudflareApi<{ name: string }[]>(token, `${zone}/sending/subdomains`);
  if (!sending.some((s) => s.name === domain))
    await cloudflareApi(token, `${zone}/sending/subdomains`, {
      method: 'POST',
      body: JSON.stringify({ name: domain }),
    });
};

export const connectWebhook = async (
  request: Request,
  env: ZeroEnv,
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>,
  auth: Auth,
  later?: (work: Promise<unknown>) => void,
) => {
  const secret = env.CONNECT_WEBHOOK_SECRET;
  const body = await request.text();
  if (
    !secret ||
    !(await verifyConnectSignature(secret, request.headers.get('connect-signature'), body))
  )
    return new Response('Unauthorized', { status: 401 });
  const event = JSON.parse(body) as ConnectEvent;
  if (event.type !== 'domain.live') return new Response(null, { status: 204 });
  const domain = normalizeDomain(event.session.domain);
  const find = () =>
    withDb((db) =>
      db.query.cloudflareMailDomain.findFirst({ where: eq(cloudflareMailDomain.domain, domain) }),
    );
  let row = await find();
  // Hosted setup names the domain in connect's pages; the session's reference is the owner.
  // Sessions from before that used the domain itself as the reference.
  const owner = event.session.reference !== domain ? event.session.reference : undefined;
  if (!row && owner) {
    const now = new Date();
    await withDb((db) =>
      db
        .insert(cloudflareMailDomain)
        .values({ domain, userId: owner, state: 'pending', createdAt: now, updatedAt: now })
        .onConflictDoNothing(),
    );
    row = await find();
  }
  // connect gives a domain one owner, so a pending row someone else started here is not proof.
  if (row && owner && row.userId !== owner && row.state !== 'live') {
    await withDb((db) =>
      db
        .update(cloudflareMailDomain)
        .set({ userId: owner, updatedAt: new Date() })
        .where(eq(cloudflareMailDomain.domain, domain)),
    );
    row = await find();
  }
  // Not ours, or another account already has it live: accept so connect stops retrying.
  if (!row || (owner && row.userId !== owner)) {
    if (row) console.warn('[cloudflare-mail] domain belongs to another account', { domain });
    return new Response(null, { status: 204 });
  }
  if (row.state !== 'live') {
    if (event.session.zone?.host !== 'cloudflare')
      return new Response('Unsupported DNS host', { status: 422 });
    try {
      await enableHostedMail(env, event.session.zone.id, domain);
    } catch (error) {
      console.error('[cloudflare-mail] enabling hosted mail failed', { domain, error: String(error) });
      return new Response('Setup failed', { status: 502 });
    }
    await withDb((db) =>
      db
        .update(cloudflareMailDomain)
        .set({
          state: 'live',
          details: { ...(row!.details as object), zoneId: event.session.zone!.id },
          updatedAt: new Date(),
        })
        .where(eq(cloudflareMailDomain.domain, domain)),
    );
  }
  // The domain joins the business its owner runs, or a new one (lib/teams).
  const ownerId = row.userId;
  try {
    await withDb((db) => attachDomain(auth, db, { domain, userId: ownerId, mailProvider: 'cloudflare' }));
  } catch (error) {
    console.error('[cloudflare-mail] attaching the domain to a business failed', { domain, error: String(error) });
    return new Response('Business failed', { status: 502 });
  }
  // The owner lands in the inbox, so the first mailbox on the domain is opened here.
  try {
    const owner = await withDb(async (db) => ({
      user: await db.query.user.findFirst({ where: eq(user.id, ownerId) }),
      has: await db.query.cloudflareMailbox.findFirst({ where: eq(cloudflareMailbox.domain, domain) }),
    }));
    if (owner.user && !owner.has)
      await openMailbox(withDb, env, {
        userId: owner.user.id,
        address: `${localPartOf(owner.user.email)}@${domain}`,
        domain,
        name: owner.user.name,
        // connect waits 10 s for this reply; the welcome and first sync finish after it.
        later,
      });
  } catch (error) {
    if (!(error instanceof MailboxTakenError)) {
      console.error('[cloudflare-mail] opening the mailbox failed', { domain, error: String(error) });
      return new Response('Mailbox failed', { status: 502 });
    }
  }
  return new Response(null, { status: 204 });
};

/** The owner's sign-in name as an address on their domain ("Ann.Lee+x@gmail.com" -> "ann.lee"). */
export const localPartOf = (email: string) =>
  email.split('@')[0]!.split('+')[0]!.toLowerCase().replace(/[^a-z0-9._-]/g, '').replace(/^[._-]+|[._-]+$/g, '') || 'hello';
