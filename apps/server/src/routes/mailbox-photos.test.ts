import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import profileConfig from '../lib/mailbox-profile.json';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import type { HonoContext } from '../ctx';
import * as schema from '../db/schema';
import type { DB } from '../db';
import { Hono } from 'hono';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
await pg.exec(`CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text, provider_id text NOT NULL, updated_at timestamp);
  CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL);
  CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL);
  INSERT INTO mail0_member VALUES ('1', 'acme', 'ann'), ('2', 'acme', 'bo');
  INSERT INTO mail0_organization_domain VALUES ('acme.test', 'acme');`);
afterAll(() => pg.close());

const files = new Map<string, { bytes: Uint8Array; contentType: string }>();
const bucket = {
  put: vi.fn(
    async (key: string, bytes: Uint8Array, o: { httpMetadata: { contentType: string } }) => {
      files.set(key, { bytes, contentType: o.httpMetadata.contentType });
    },
  ),
  delete: vi.fn(async (key: string) => void files.delete(key)),
  // As R2: no body when the caller's copy is current.
  get: async (key: string, { onlyIf }: { onlyIf: Headers }) => {
    const file = files.get(key);
    if (!file) return null;
    const found = { httpEtag: `"${key}"`, httpMetadata: { contentType: file.contentType } };
    return onlyIf.get('If-None-Match') === found.httpEtag ? found : { ...found, body: file.bytes };
  },
};
const limit = vi.fn(async () => ({ success: true, limit: 1, remaining: 1, reset: 0 }));
vi.mock('../env', () => ({
  env: { THREADS_BUCKET: bucket, VITE_PUBLIC_BACKEND_URL: 'https://api.test' },
}));
vi.mock('../lib/rate-limit-store', async (original) => ({
  ...(await original<object>()),
  durableObjectStore: { limit },
}));
vi.mock('../lib/mail-providers', () => ({
  photoProviders: ['cloudflare'],
  findMailProvider: (id: string) => ({ capabilities: { keepsProfile: id === 'google' } }),
}));
const withDb = vi.fn((run: (db: DB) => unknown) => run(db));
vi.mock('../lib/server-utils', () => ({
  getZeroAgent: vi.fn(),
  withDb,
  withFreshDb: (run: (db: DB) => unknown) => run(db),
  getZeroDB: async (userId: string) => ({
    findUserConnection: async (id: string) =>
      (
        await pg.query('SELECT * FROM mail0_connection WHERE id = $1 AND user_id = $2', [
          id,
          userId,
        ])
      ).rows.map((row) => ({ ...(row as object), providerId: (row as never)['provider_id'] }))[0],
  }),
}));
const { mailboxPhotosRouter } = await import('./mailbox-photos');

const as = (userId?: string) => {
  const app = new Hono<HonoContext>()
    .use(async (c, next) => {
      c.set('sessionUser', (userId && { id: userId }) as never);
      await next();
    })
    .route('/', mailboxPhotosRouter);
  app.onError((error, c) => c.text(`app: ${error.message}`, 500));
  return (method: string, init: RequestInit = {}, box = 'box') =>
    app.request(`/${box}`, { method, ...init });
};
const png = (rest = 'rest') => Uint8Array.from(`\x89PNG\r\n\x1a\n${rest}`, (c) => c.charCodeAt(0));
const row = async (box = 'box') =>
  (
    await pg.query<{ user_id: string; picture: string | null }>(
      'SELECT user_id, picture FROM mail0_connection WHERE id = $1',
      [box],
    )
  ).rows[0]!;

beforeEach(async () => {
  profileConfig.photoUploads = true;
  files.clear();
  vi.clearAllMocks();
  await pg.exec(`DELETE FROM mail0_connection;
    INSERT INTO mail0_connection (id, user_id, email, provider_id) VALUES
      ('box', 'ann', 'ann@acme.test', 'cloudflare'), ('gmail', 'ann', 'ann@gmail.test', 'google');`);
});

describe('seeing a mailbox photo', () => {
  it('serves the owner and colleagues, and nobody else', async () => {
    expect((await as('ann')('GET')).status).toBe(404);
    await as('ann')('POST', { body: png() });
    withDb.mockClear();
    for (const viewer of ['ann', 'bo']) {
      const seen = await as(viewer)('GET');
      expect(seen.status).toBe(200);
      expect(new Uint8Array(await seen.arrayBuffer())).toEqual(png());
    }
    // Never from a read that may be 75 seconds old.
    expect(withDb).not.toHaveBeenCalled();
    expect((await as()('GET')).status).toBe(401);
    expect((await as('stranger')('GET')).status).toBe(404);
  });

  it('is asked for again each time, sent only when changed, and gone once removed', async () => {
    await as('ann')('POST', { body: png() });
    const first = await as('bo')('GET');
    const etag = first.headers.get('ETag')!;
    expect(Object.fromEntries(first.headers)).toMatchObject({
      'content-type': 'image/png',
      'cache-control': 'private, no-cache',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "default-src 'none'",
    });
    const again = await as('bo')('GET', { headers: { 'If-None-Match': etag } });
    expect(again.status).toBe(304);
    expect(await again.text()).toBe('');
    expect(again.headers.get('ETag')).toBe(etag);

    expect((await as('ann')('DELETE')).status).toBe(204);
    expect((await as('bo')('GET', { headers: { 'If-None-Match': etag } })).status).toBe(404);
    expect(files.size).toBe(0);
  });
});

describe('changing a mailbox photo', () => {
  it('keeps each photo in its own file and drops the one it replaces', async () => {
    const { picture } = (await (await as('ann')('POST', { body: png('1') })).json()) as {
      picture: string;
    };
    expect(picture).toMatch(/^https:\/\/api\.test\/api\/mailbox-photos\/box\?v=.+/);
    const [first] = files.keys();
    await as('ann')('POST', { body: png('2') });
    expect([...files.keys()]).toEqual([expect.stringMatching(/^box\/photo\/.+/)]);
    expect(files.has(first!)).toBe(false);
  });

  it('refuses anyone but the holder, and a mailbox whose provider keeps the photo', async () => {
    expect((await as()('POST', { body: png() })).status).toBe(401);
    expect((await as('bo')('POST', { body: png() })).status).toBe(404);
    expect((await as('bo')('DELETE')).status).toBe(404);
    const gmail = await as('ann')('POST', { body: png() }, 'gmail');
    expect(gmail.status).toBe(403);
    expect(await gmail.json()).toMatchObject({ reason: 'mailboxLacksFeature' });
    limit.mockResolvedValueOnce({ success: false, limit: 1, remaining: 0, reset: 0 });
    expect((await as('ann')('POST', { body: png() })).status).toBe(429);
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it('takes no uploads while they are switched off', async () => {
    profileConfig.photoUploads = false;
    const off = await as('ann')('POST', { body: png() });
    expect(await off.json()).toMatchObject({ reason: 'mailboxLacksFeature' });
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it('refuses a file that is not a photo we take', async () => {
    for (const body of ['<svg onload=alert(1)>', 'GIF89a', undefined]) {
      const refused = await as('ann')('POST', { body });
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ reason: 'photoRefused', params: { max: 5 } });
    }
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it('stops reading at the limit, whatever size was declared', async () => {
    const declared = await as('ann')('POST', {
      body: png(),
      headers: { 'Content-Length': '5242881' },
    });
    expect(declared.status).toBe(400);

    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull: (controller) => {
        sent += 1;
        controller.enqueue(new Uint8Array(1024 * 1024));
      },
    });
    const endless = await as('ann')('POST', { body, duplex: 'half' } as RequestInit);
    expect(endless.status).toBe(400);
    expect(sent).toBeLessThan(10);
    expect(bucket.put).not.toHaveBeenCalled();
  });

  it('never puts a photo on a mailbox that passed to someone else during the upload', async () => {
    bucket.put.mockImplementationOnce(async (key) => {
      files.set(key, { bytes: png(), contentType: 'image/png' });
      await pg.exec("UPDATE mail0_connection SET user_id = 'bo' WHERE id = 'box'");
    });
    expect((await as('ann')('POST', { body: png() })).status).toBe(404);
    expect(await row()).toEqual({ user_id: 'bo', picture: null });
    expect(files.size).toBe(0);
  });

  it('keeps the old photo when saving the new one fails', async () => {
    await as('ann')('POST', { body: png('old') });
    const before = await row();
    const [file] = files.keys();
    vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('database down'));
    const failed = await as('ann')('POST', { body: png('new') });
    expect(await failed.text()).toBe('app: database down');
    expect(await row()).toEqual(before);
    expect([...files.keys()]).toEqual([file]);
  });
});
