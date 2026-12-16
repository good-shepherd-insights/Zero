import { connectWebhook, enableHostedMail, localPartOf } from './connect-webhook';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { verifyWebhookSignature } from '../webhook-signature';
import { openMailbox } from './open-mailbox';
import type { ZeroEnv } from '../../env';
import { attachDomain } from '../teams';

vi.mock('./open-mailbox', () => ({ openMailbox: vi.fn(async () => ({ id: 'c1', address: '' })) }));
vi.mock('../teams', () => ({ attachDomain: vi.fn(async () => {}) }));
vi.mock('../../env', () => ({ env: {} }));

const secret = 'whsec_test';
const auth = {} as never;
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

describe('verifyWebhookSignature', () => {
  it('accepts a fresh signature and rejects a wrong key, changed body or old timestamp', async () => {
    const body = '{"a":1}';
    expect(await verifyWebhookSignature(secret, await signed(body), body)).toBe(true);
    expect(await verifyWebhookSignature(secret, await signed(body, undefined, 'other'), body)).toBe(
      false,
    );
    expect(await verifyWebhookSignature(secret, await signed(body), '{"a":2}')).toBe(false);
    expect(
      await verifyWebhookSignature(
        secret,
        await signed(body, Math.floor(Date.now() / 1000) - 3600),
        body,
      ),
    ).toBe(false);
    expect(await verifyWebhookSignature(secret, null, body)).toBe(false);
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
  type Row = { domain?: string; userId: string; state: string; details: object | null };
  const fakeDb = (start: Row | undefined, hasMailbox = false) => {
    let row = start;
    const updates: unknown[] = [];
    const db = {
      query: {
        cloudflareMailDomain: { findFirst: async () => row },
        user: {
          findFirst: async () => ({ id: row?.userId, email: 'Ann.Lee+x@example.com', name: 'Ann' }),
        },
        cloudflareMailbox: { findFirst: async () => (hasMailbox ? {} : undefined) },
      },
      insert: () => ({
        values: (v: Row) => ({ onConflictDoNothing: async () => void (row ??= v) }),
      }),
      update: () => ({
        set: (v: Partial<Row>) => ({
          where: async () => {
            updates.push(v);
            row = { ...row!, ...v };
          },
        }),
      }),
    };
    return {
      withDb: (<T>(run: (d: never) => Promise<T>) => run(db as never)) as never,
      updates,
      row: () => row,
    };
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
    expect((await connectWebhook(await post(event, 't=1,v1=00'), env, withDb, auth)).status).toBe(
      401,
    );
  });

  it('answers 400 to a signed event of the wrong shape', async () => {
    const bad = { type: 'domain.live', session: {} };
    expect(
      (await connectWebhook(await post(bad), env, fakeDb(undefined).withDb, auth)).status,
    ).toBe(400);
  });

  it('sets up mail and marks the domain live', async () => {
    const { withDb, updates } = fakeDb({
      userId: 'u1',
      state: 'pending',
      details: { note: 'kept' },
    });
    expect((await connectWebhook(await post(event), env, withDb, auth)).status).toBe(204);
    expect(calls).toContain('PUT /zones/z1/email/routing/rules/catch_all');
    expect(updates).toEqual([
      expect.objectContaining({ state: 'live', details: { note: 'kept', zoneId: 'z1' } }),
    ]);
  });

  it('asks connect to retry when Cloudflare fails, without marking it live', async () => {
    failPath = '/catch_all';
    const { withDb, updates } = fakeDb({ userId: 'u1', state: 'pending', details: {} });
    expect((await connectWebhook(await post(event), env, withDb, auth)).status).toBe(502);
    expect(updates).toEqual([]);
  });

  it('accepts events for unknown domains and non-live events without changes', async () => {
    const none = fakeDb(undefined);
    expect((await connectWebhook(await post(event), env, none.withDb, auth)).status).toBe(204);
    const pending = fakeDb({ userId: 'u1', state: 'pending', details: {} });
    expect(
      (
        await connectWebhook(
          await post({ ...event, type: 'domain.stalled' }),
          env,
          pending.withDb,
          auth,
        )
      ).status,
    ).toBe(204);
    expect([...none.updates, ...pending.updates, ...calls]).toEqual([]);
  });

  it('records a domain named in connect for its owner and opens their first mailbox', async () => {
    vi.mocked(openMailbox).mockClear();
    const db = fakeDb(undefined);
    const live = { ...event, session: { ...event.session, reference: 'u1' } };
    expect((await connectWebhook(await post(live), env, db.withDb, auth)).status).toBe(204);
    expect(db.row()).toMatchObject({ domain: 'acme.test', userId: 'u1' });
    expect(attachDomain).toHaveBeenCalledWith({}, expect.anything(), {
      domain: 'acme.test',
      userId: 'u1',
      mailProvider: 'cloudflare',
    });
    expect(openMailbox).toHaveBeenCalledWith(expect.anything(), env, {
      userId: 'u1',
      address: 'ann.lee@acme.test',
      domain: 'acme.test',
      name: 'Ann',
    });
  });

  it("hands a pending domain to connect's owner, but leaves one another account has live", async () => {
    vi.mocked(openMailbox).mockClear();
    const live = { ...event, session: { ...event.session, reference: 'u1' } };
    const squatted = fakeDb({ userId: 'squatter', state: 'pending', details: {} });
    expect((await connectWebhook(await post(live), env, squatted.withDb, auth)).status).toBe(204);
    expect(squatted.row()).toMatchObject({ userId: 'u1', state: 'live' });
    vi.mocked(openMailbox).mockClear();
    const other = fakeDb({ userId: 'owner', state: 'live', details: {} });
    expect((await connectWebhook(await post(live), env, other.withDb, auth)).status).toBe(204);
    expect(other.updates).toEqual([]);
    const already = fakeDb({ userId: 'u1', state: 'live', details: {} }, true);
    expect((await connectWebhook(await post(live), env, already.withDb, auth)).status).toBe(204);
    expect(openMailbox).not.toHaveBeenCalled();
  });

  it('still finishes a session from before, whose reference is the domain', async () => {
    const legacy = fakeDb({ userId: 'u1', state: 'pending', details: {} });
    const live = { ...event, session: { ...event.session, reference: 'acme.test' } };
    expect((await connectWebhook(await post(live), env, legacy.withDb, auth)).status).toBe(204);
    expect(legacy.updates).toEqual([expect.objectContaining({ state: 'live' })]);
  });
});

describe('localPartOf', () => {
  it('turns a sign-in email into an address name', () => {
    expect(localPartOf('Ann.Lee+news@gmail.com')).toBe('ann.lee');
    expect(localPartOf('__@x.com')).toBe('hello');
  });
});
