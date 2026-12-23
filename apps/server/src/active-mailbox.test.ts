import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from './db/schema';

vi.mock('cloudflare:workers', () => ({
  env: {},
  DurableObject: class {},
  RpcTarget: class {},
  WorkerEntrypoint: class {},
}));
// The rest of the worker, which runs only on Cloudflare.
vi.mock('hono-agents', () => ({ agentsMiddleware: vi.fn() }));
vi.mock('./routes/agent', () => ({}));
vi.mock('./pipelines', () => ({}));
vi.mock('./lib/retired-durable-objects', () => ({}));

const { ZeroDB } = await import('./main');
const pg = new PGlite();
const zeroDb: InstanceType<typeof ZeroDB> = Object.assign(Object.create(ZeroDB.prototype), {
  db: drizzle(pg, { schema }),
});

beforeAll(() =>
  pg.exec(`CREATE TABLE mail0_user (id text PRIMARY KEY, default_connection_id text);
    CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text, access_token text, refresh_token text, scope text, provider_id text, expires_at timestamp, created_at timestamp NOT NULL, updated_at timestamp, mail_type text);
    INSERT INTO mail0_user VALUES ('ann', NULL);
    INSERT INTO mail0_connection (id, user_id, email, created_at) VALUES ('newer', 'ann', 'b@x.test', '2026-02-01'), ('oldest', 'ann', 'a@x.test', '2026-01-01'), ('bobs', 'bob', 'c@x.test', '2025-01-01');`),
);
afterAll(() => pg.close());

it.each([null, 'removed', 'bobs'])(
  'opens the oldest mailbox of someone whose last opened one is %s',
  async (last) => {
    await pg.query('UPDATE mail0_user SET default_connection_id = $1', [last]);
    expect((await zeroDb.findActiveConnection('ann'))?.id).toBe('oldest');
  },
);

it('opens the one opened last, while they have it', async () => {
  await pg.exec("UPDATE mail0_user SET default_connection_id = 'newer'");
  expect((await zeroDb.findActiveConnection('ann'))?.id).toBe('newer');
});
