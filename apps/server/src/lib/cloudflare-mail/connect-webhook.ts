/**
 * POST /inbound/cloudflare: the connect service reports a customer domain live (its zone is
 * now in our Cloudflare account). Turns on Email Routing to this worker and Email Sending for
 * the domain, then marks it live so mailboxes can be created on it. A non-2xx reply makes
 * connect retry; enableHostedMail picks up where a failed attempt stopped.
 */
import { cloudflareMailDomain } from '../../db/schema';
import { normalizeDomain } from './domains';
import type { ZeroEnv } from '../../env';
import type { DB } from '../../db';
import { eq } from 'drizzle-orm';

export interface ConnectEvent {
  type: 'domain.live' | 'domain.stalled' | 'domain.expired';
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
  // Adds and locks the MX and SPF records.
  if (!routing.enabled)
    await cloudflareApi(token, `${zone}/routing/dns`, {
      method: 'POST',
      body: JSON.stringify({ name: domain }),
    });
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
) => {
  const secret = env.CONNECT_WEBHOOK_SECRET;
  const body = await request.text();
  if (
    !secret ||
    !(await verifyConnectSignature(secret, request.headers.get('connect-signature'), body))
  )
    return new Response('Unauthorized', { status: 401 });
  const event = JSON.parse(body) as ConnectEvent;
  const domain = normalizeDomain(event.session.domain);
  const row = await withDb((db) =>
    db.query.cloudflareMailDomain.findFirst({ where: eq(cloudflareMailDomain.domain, domain) }),
  );
  // Not ours (or already removed): accept it so connect stops retrying.
  if (!row) return new Response(null, { status: 204 });
  if (event.type !== 'domain.live' || row.state === 'live')
    return new Response(null, { status: 204 });
  if (event.session.zone?.host !== 'cloudflare')
    return new Response('Unsupported DNS host', { status: 422 });
  try {
    await enableHostedMail(env, event.session.zone.id, domain);
  } catch (error) {
    console.error('[cloudflare-mail] enabling hosted mail failed', {
      domain,
      error: String(error),
    });
    return new Response('Setup failed', { status: 502 });
  }
  await withDb((db) =>
    db
      .update(cloudflareMailDomain)
      .set({
        state: 'live',
        details: { ...(row.details as object), zoneId: event.session.zone!.id },
        updatedAt: new Date(),
      })
      .where(eq(cloudflareMailDomain.domain, domain)),
  );
  return new Response(null, { status: 204 });
};
