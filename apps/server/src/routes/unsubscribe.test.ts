import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CredentialCipher } from '../lib/crypto/credentials';
import { toBase64Url } from '../lib/base64url';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import type { HonoContext } from '../ctx';
import * as schema from '../db/schema';
import type { DB } from '../db';
import { Hono } from 'hono';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL);
  CREATE TABLE mail0_outreach_opt_out (organization_id text NOT NULL, address text NOT NULL, reason text NOT NULL, created_at timestamp NOT NULL, PRIMARY KEY (organization_id, address));
  INSERT INTO mail0_organization VALUES ('acme', 'Example Comfort'), ('other', 'Example Roofing');`);
afterAll(() => pg.close());

const key = (version: number) => `${version}:${btoa(String(version).repeat(32))}`;
const limit = vi.fn();
const { env } = vi.hoisted(() => ({
  env: { VITE_PUBLIC_APP_URL: 'https://app.test', AIINBX_API_KEY: 'test-key' } as Record<
    string,
    string
  >,
}));
vi.mock('../env', () => ({ env }));
vi.mock('../lib/rate-limit-store', async (original) => ({
  ...(await original<object>()),
  limitWithin: limit,
}));
vi.mock('../lib/server-utils', () => ({
  withDb: (run: (db: DB) => unknown) => run(db),
  getActiveConnection: vi.fn(),
}));

/** A stand-in for AI Inbx, where acme has a space: who is on which list. */
let listed: { key: string; scope: string; space_id: string; addresses: string[] }[];
let down: boolean;
vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
  if (down) return Response.json({ code: 'unavailable' }, { status: 503 });
  const { pathname, searchParams } = new URL(input);
  if (init.method !== 'POST')
    return Response.json({
      data: searchParams.get('external_id') === 'acme' ? [{ id: 'spc_1' }] : [],
    });
  expect(pathname).toBe('/api/v2/suppressions');
  listed.push(JSON.parse(String(init.body)));
  return Response.json({ data: [] }, { status: 201 });
});
/** What a request leaves for after its answer. */
let after: Promise<unknown>[];
const executionCtx = {
  waitUntil: (work: Promise<unknown>) => void after.push(work),
  passThroughOnException: () => {},
  props: {},
};

const { shareAllOptOuts } = await import('../lib/outreach/copy-opt-outs');
const { unsubscribeRouter: page } = await import('../trpc/routes/unsubscribe');
const { sealUnsubscriber } = await import('../lib/outreach/link');
const { unsubscribeRouter } = await import('./unsubscribe');
const app = new Hono<HonoContext>().route('/unsubscribe', unsubscribeRouter);

const caller = page.createCaller({
  c: {
    req: { header: () => '198.51.100.1' },
    res: { headers: new Headers() },
    var: {},
    executionCtx,
  },
} as never);
const ann = { organizationId: 'acme', address: 'Ann <Ann@Example.com>' };
const optOuts = async () =>
  (await pg.query('SELECT organization_id, address, reason FROM mail0_outreach_opt_out')).rows;
const stored = [{ organization_id: 'acme', address: 'ann@example.com', reason: 'unsubscribe' }];
const post = (token: string, body = 'List-Unsubscribe=One-Click') =>
  app.request(
    `/unsubscribe/${token}`,
    {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'CF-Connecting-IP': '198.51.100.1',
      },
    },
    {},
    executionCtx,
  );

beforeEach(async () => {
  listed = [];
  after = [];
  down = false;
  env.CREDENTIALS_ENCRYPTION_KEYS = key(1);
  limit.mockReset().mockResolvedValue({ success: true, limit: 1, remaining: 1, reset: 0 });
  await pg.exec('DELETE FROM mail0_outreach_opt_out');
});

describe('the unsubscribe page', () => {
  it('names the business when opened and opts nobody out', async () => {
    const token = await sealUnsubscriber(ann);
    expect(await caller.business({ token })).toBe('Example Comfort');
    expect(await optOuts()).toEqual([]);
  });

  it('keeps the bare address in lower case, for that business only, and once', async () => {
    const token = await sealUnsubscriber(ann);
    const first = await caller.confirm({ token });
    expect(await caller.confirm({ token })).toEqual(first);
    expect(await optOuts()).toEqual(stored);
  });

  it('has nothing readable in its link', async () => {
    const token = await sealUnsubscriber(ann);
    expect(token).toMatch(/^[\w-]+$/);
    expect(atob(token.replace(/-/g, '+').replace(/_/g, '/')).toLowerCase()).not.toMatch(/ann|acme/);
  });

  it('opens a link made before a new key was added', async () => {
    const token = await sealUnsubscriber(ann);
    env.CREDENTIALS_ENCRYPTION_KEYS = `${key(2)},${key(1)}`;
    await caller.confirm({ token });
    expect(await optOuts()).toEqual(stored);
  });

  it('gives every link that does not work the same answer', async () => {
    const token = await sealUnsubscriber(ann);
    const swapped = token.slice(0, -8) + (token.at(-8) === 'A' ? 'B' : 'A') + token.slice(-7);
    const gone = await sealUnsubscriber({ ...ann, organizationId: 'deleted' });
    for (const broken of [swapped, token.slice(0, 40), 'x', '%%%', '', gone]) {
      const refusal = { reason: 'unsubscribeLinkBroken', params: undefined, detail: undefined };
      await expect(caller.business({ token: broken })).rejects.toMatchObject(refusal);
      await expect(caller.confirm({ token: broken })).rejects.toMatchObject(refusal);
    }
    env.CREDENTIALS_ENCRYPTION_KEYS = key(2);
    await expect(caller.confirm({ token })).rejects.toThrow('unsubscribeLinkBroken');
    expect(await optOuts()).toEqual([]);
  });

  it('has one link per business and address, and still opens links made before that', async () => {
    const link = await sealUnsubscriber(ann);
    expect(await sealUnsubscriber(ann)).toBe(link);
    expect(await sealUnsubscriber({ ...ann, organizationId: 'other' })).not.toBe(link);
    expect(await sealUnsubscriber({ ...ann, address: 'bo@example.com' })).not.toBe(link);
    const old = await new CredentialCipher(key(1)).encrypt(
      JSON.stringify([ann.organizationId, ann.address]),
      'unsubscribe-link',
    );
    const token = toBase64Url(`${old.keyVersion}:${old.iv}:${old.ciphertext}`);
    expect(token).not.toBe(link);
    await caller.confirm({ token });
    expect(await optOuts()).toEqual(stored);
  });

  it('does not call a link broken when the keys are missing', async () => {
    const token = await sealUnsubscriber(ann);
    env.CREDENTIALS_ENCRYPTION_KEYS = '';
    await expect(caller.confirm({ token })).rejects.toThrow('CREDENTIALS_ENCRYPTION_KEYS');
  });

  it('refuses over the limit, but not when the limit cannot be checked', async () => {
    const token = await sealUnsubscriber(ann);
    limit.mockResolvedValueOnce({ success: false, limit: 1, remaining: 0, reset: 0 });
    await expect(caller.confirm({ token })).rejects.toThrow('rateLimited');
    expect(await optOuts()).toEqual([]);
    limit.mockRejectedValue(new Error('down'));
    await caller.confirm({ token });
    expect(await optOuts()).toEqual(stored);
  });
});

describe('a copy a provider already holds for later', () => {
  // Marketing copies name this list (driver/aiinbx.test.ts), and it is checked as they leave.
  const stopped = {
    key: 'marketing',
    scope: 'all',
    space_id: 'spc_1',
    addresses: ['ann@example.com'],
  };

  it('is stopped by an opt-out on the page and by one click', async () => {
    const token = await sealUnsubscriber(ann);
    await caller.confirm({ token });
    await post(token);
    await Promise.all(after);
    expect(listed).toEqual([stopped, stopped]);
  });

  it('is stopped by the daily run when the provider was down', async () => {
    down = true;
    await caller.confirm({ token: await sealUnsubscriber(ann) });
    await Promise.all(after);
    expect(await optOuts()).toEqual(stored);
    expect(listed).toEqual([]);
    down = false;
    // One with no space there, and more than fit in one call.
    await caller.confirm({ token: await sealUnsubscriber({ ...ann, organizationId: 'other' }) });
    await pg.exec(`INSERT INTO mail0_outreach_opt_out
      SELECT 'acme', 'p' || n || '@example.com', 'manual', now() FROM generate_series(1, 1000) n`);
    await shareAllOptOuts(db);
    expect(listed.map(({ addresses, ...list }) => [list, addresses.length])).toEqual(
      [1000, 1].map((count) => [{ key: 'marketing', scope: 'all', space_id: 'spc_1' }, count]),
    );
    expect(listed.flatMap(({ addresses }) => addresses)).toContain('ann@example.com');
  });
});

describe('the address in the List-Unsubscribe header', () => {
  it('opts out on a one-click post, without a redirect', async () => {
    const response = await post(await sealUnsubscriber(ann));
    expect(response.status).toBe(200);
    expect(await optOuts()).toEqual(stored);
  });

  it('sends someone who opens it to the page, and opts nobody out', async () => {
    const token = await sealUnsubscriber(ann);
    const response = await app.request(`/unsubscribe/${token}`);
    expect(response.headers.get('Location')).toBe(`https://app.test/unsubscribe/${token}`);
    expect(await optOuts()).toEqual([]);
  });

  it('refuses any other post, a broken link and one over the limit', async () => {
    const token = await sealUnsubscriber(ann);
    expect((await post(token, 'x=1')).status).toBe(400);
    expect((await post('x')).status).toBe(404);
    limit.mockResolvedValueOnce({ success: false, limit: 1, remaining: 0, reset: 0 });
    expect((await post(token)).status).toBe(429);
    expect(await optOuts()).toEqual([]);
  });
});
