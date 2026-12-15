import { connectWebhook, enableHostedMail, verifyConnectSignature } from './connect-webhook';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ZeroEnv } from '../../env';

const secret = 'whsec_test';
const env = {
  CONNECT_WEBHOOK_SECRET: secret,
  CLOUDFLARE_MAIL_ROUTING_TOKEN: 'token',
  CLOUDFLARE_MAIL_WORKER: 'zero-server-dev',
} as unknown as ZeroEnv;

const signed = async (body: string, t = Math.floor(Date.now() / 1000), key = secret) => {
  const k = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${t}.${body}`));
  return `t=${t},v1=${[...new Uint8Array(mac)].map((b) => b.toString(16).padStart(2, '0')).join('')}`;
};

/** Fake Cloudflare API: routing on/off and sending subdomains, recording every call. */
let routingEnabled: boolean;
let sendingNames: string[];
let failPath: string | null;
const calls: string[] = [];
beforeEach(() => {
  routingEnabled = false;
  sendingNames = [];
  failPath = null;
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = input.replace('https://api.cloudflare.com/client/v4', '');
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (failPath && path.endsWith(failPath))
        return Response.json({ success: false, errors: [{ code: 1, message: 'no' }] });
      if (path.endsWith('/email/routing') && !init?.method)
        return Response.json({ success: true, result: { enabled: routingEnabled } });
      if (path.endsWith('/sending/subdomains') && !init?.method)
        return Response.json({ success: true, result: sendingNames.map((name) => ({ name })) });
      return Response.json({ success: true, result: {} });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('verifyConnectSignature', () => {
  it('accepts a fresh signature and rejects a wrong key, changed body or old timestamp', async () => {
    const body = '{"a":1}';
    expect(await verifyConnectSignature(secret, await signed(body), body)).toBe(true);
    expect(await verifyConnectSignature(secret, await signed(body, undefined, 'other'), body)).toBe(
      false,
    );
    expect(await verifyConnectSignature(secret, await signed(body), '{"a":2}')).toBe(false);
    expect(
      await verifyConnectSignature(
        secret,
        await signed(body, Math.floor(Date.now() / 1000) - 3600),
        body,
      ),
    ).toBe(false);
    expect(await verifyConnectSignature(secret, null, body)).toBe(false);
  });
});

describe('enableHostedMail', () => {
  it('turns on routing, the worker catch-all and sending', async () => {
    await enableHostedMail(env, 'z1', 'acme.test');
    expect(calls).toEqual([
      'GET /zones/z1/email/routing',
      'POST /zones/z1/email/routing/dns',
      'PUT /zones/z1/email/routing/rules/catch_all',
      'GET /zones/z1/email/sending/subdomains',
      'POST /zones/z1/email/sending/subdomains',
    ]);
  });

  it('skips what is already on, so a retry finishes a partial run', async () => {
    routingEnabled = true;
    sendingNames = ['acme.test'];
    await enableHostedMail(env, 'z1', 'acme.test');
    expect(calls.filter((c) => c.startsWith('POST'))).toEqual([]);
  });
});

describe('connectWebhook', () => {
  const event = {
    type: 'domain.live',
    session: { id: 's1', domain: 'Acme.test', zone: { host: 'cloudflare', id: 'z1' } },
  };
  const fakeDb = (row: { state: string; details: object } | undefined) => {
    const updates: unknown[] = [];
    const db = {
      query: { cloudflareMailDomain: { findFirst: async () => row } },
      update: () => ({ set: (v: unknown) => ({ where: async () => void updates.push(v) }) }),
    };
    return { withDb: (<T>(run: (d: never) => Promise<T>) => run(db as never)) as never, updates };
  };
  const post = async (body: unknown, header?: string) => {
    const text = JSON.stringify(body);
    return new Request('https://api.test/inbound/cloudflare', {
      method: 'POST',
      body: text,
      headers: { 'connect-signature': header ?? (await signed(text)) },
    });
  };

  it('refuses a bad signature', async () => {
    const { withDb } = fakeDb(undefined);
    expect((await connectWebhook(await post(event, 't=1,v1=00'), env, withDb)).status).toBe(401);
  });

  it('sets up mail and marks the domain live', async () => {
    const { withDb, updates } = fakeDb({ state: 'pending', details: { setupUrl: 'u' } });
    expect((await connectWebhook(await post(event), env, withDb)).status).toBe(204);
    expect(calls).toContain('PUT /zones/z1/email/routing/rules/catch_all');
    expect(updates).toEqual([
      expect.objectContaining({ state: 'live', details: { setupUrl: 'u', zoneId: 'z1' } }),
    ]);
  });

  it('asks connect to retry when Cloudflare fails, without marking it live', async () => {
    failPath = '/catch_all';
    const { withDb, updates } = fakeDb({ state: 'pending', details: {} });
    expect((await connectWebhook(await post(event), env, withDb)).status).toBe(502);
    expect(updates).toEqual([]);
  });

  it('accepts events for unknown domains and non-live events without changes', async () => {
    const none = fakeDb(undefined);
    expect((await connectWebhook(await post(event), env, none.withDb)).status).toBe(204);
    const pending = fakeDb({ state: 'pending', details: {} });
    expect(
      (await connectWebhook(await post({ ...event, type: 'domain.stalled' }), env, pending.withDb))
        .status,
    ).toBe(204);
    expect([...none.updates, ...pending.updates, ...calls]).toEqual([]);
  });
});
