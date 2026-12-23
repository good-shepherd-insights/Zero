import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { oauthStateStore, type PendingOAuthState } from './oauth-state';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

const pending: PendingOAuthState = {
  userId: 'u1',
  provider: 'microsoft',
  verifier: 'v'.repeat(43),
  loginHint: 'me@outlook.test',
};

describe('oauthStateStore', () => {
  let pg: PGlite;
  let store: ReturnType<typeof oauthStateStore>;

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
    pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_verification (id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL,
      expires_at timestamp NOT NULL, created_at timestamp, updated_at timestamp);`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    store = oauthStateStore(<T>(run: (db: DB) => Promise<T>) => run(db));
  });
  afterEach(() => vi.useRealTimers());

  it('gives back what was stored, once', async () => {
    await store.put('s1', pending, 600);
    expect(await store.take('s1')).toEqual(pending);
    expect(await store.take('s1')).toBeNull();
    expect(await store.take('unknown')).toBeNull();
  });

  it('lets only one of two concurrent callbacks take a state', async () => {
    await store.put('s1', pending, 600);
    const taken = await Promise.all([store.take('s1'), store.take('s1')]);
    expect(taken.filter(Boolean)).toHaveLength(1);
  });

  it('refuses an expired state, and removes it', async () => {
    await store.put('s1', pending, 600);
    vi.setSystemTime(new Date('2026-12-15T12:10:00Z'));
    expect(await store.take('s1')).toBeNull();
    expect((await pg.query('SELECT 1 FROM mail0_verification')).rows).toHaveLength(0);
  });

  it('drops its own expired states on the next start, and leaves other rows alone', async () => {
    await pg.exec(`INSERT INTO mail0_verification (id, identifier, value, expires_at)
      VALUES ('other', 'email-verification', 'x', '2026-12-15T11:00:00')`);
    await store.put('old', pending, 600);
    vi.setSystemTime(new Date('2026-12-15T12:20:00Z'));
    await store.put('new', pending, 600);
    const rows = await pg.query<{ identifier: string }>(
      'SELECT identifier FROM mail0_verification ORDER BY identifier',
    );
    expect(rows.rows.map((r) => r.identifier)).toEqual(['email-verification', 'imap-oauth:new']);
  });

  it('treats a row that is not a valid sign-in as missing, and removes it', async () => {
    const bad = [
      'not json',
      '{}',
      JSON.stringify({ ...pending, provider: 'yahoo' }),
      JSON.stringify({ ...pending, verifier: 7 }),
    ];
    for (const [i, value] of bad.entries())
      await pg.query(
        "INSERT INTO mail0_verification (id, identifier, value, expires_at) VALUES ($1, $2, $3, '2026-12-15T12:30:00')",
        [`bad${i}`, `imap-oauth:bad${i}`, value],
      );
    for (const i of bad.keys()) expect(await store.take(`bad${i}`)).toBeNull();
    expect((await pg.query('SELECT 1 FROM mail0_verification')).rows).toHaveLength(0);
  });
});
