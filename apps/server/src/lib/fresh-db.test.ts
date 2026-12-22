import { expect, it, vi } from 'vitest';

const transaction = vi.fn((run: (tx: string) => unknown) => run('tx'));
vi.mock('./scoped-rpc', () => ({}));
vi.mock('dormroom', () => ({}));
vi.mock('../env', () => ({ env: { HYPERDRIVE: { connectionString: 'postgres://db' } } }));
vi.mock('../db', () => ({ createDb: () => ({ db: { transaction }, conn: { end: vi.fn() } }) }));
const { withFreshDb } = await import('./server-utils');

it('reads inside a transaction, which Hyperdrive never answers from its cache', async () => {
  expect(await withFreshDb(async (db) => db)).toBe('tx');
});
