import { PgDialect } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';

const transaction = vi.fn((run: (tx: string) => unknown) => run('tx'));
vi.mock('./scoped-rpc', () => ({}));
vi.mock('dormroom', () => ({}));
vi.mock('../env', () => ({ env: { HYPERDRIVE: { connectionString: 'postgres://db' } } }));
vi.mock('../db', async (actual) => ({
  ...(await actual<typeof import('../db')>()),
  createDb: () => ({ db: { transaction }, conn: { end: vi.fn() } }),
}));
const { withFreshDb } = await import('./server-utils');
const { uncached } = await import('../db');

it('reads inside a transaction, which Hyperdrive never answers from its cache', async () => {
  expect(await withFreshDb(async (db) => db)).toBe('tx');
});

it('marks a single read with a function Hyperdrive never caches', () => {
  expect(new PgDialect().sqlToQuery(uncached).sql).toBe('now() is not null');
});
