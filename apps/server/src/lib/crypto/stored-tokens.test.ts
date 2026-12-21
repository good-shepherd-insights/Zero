import { decryptOAuthToken } from 'better-auth/oauth2';
import { describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

const env = vi.hoisted(() => ({
  CREDENTIALS_ENCRYPTION_KEYS: `1:${btoa('k'.repeat(32))}` as string | undefined,
  BETTER_AUTH_SECRET: 'a-secret-for-this-test-only-0123456789',
}));
vi.mock('../../env', () => ({ env }));
const { openToken, sealStoredTokens, sealToken } = await import('./stored-tokens');
const ann = { userId: 'ann', email: 'ann@x.test' };

describe('stored tokens', () => {
  it('come back for their own row only, and older readable ones and markers pass through', async () => {
    const stored = await sealToken('ya29.secret', ann);
    expect(stored).not.toContain('ya29');
    expect(await openToken(stored, ann)).toBe('ya29.secret');
    await expect(openToken(stored, { ...ann, userId: 'bo' })).rejects.toThrow();
    expect(await openToken('ya29.old', ann)).toBe('ya29.old');
    expect(await openToken('imap:managed', ann)).toBe('imap:managed');
  });

  it('are refused, not stored readable, without a key', async () => {
    const keys = env.CREDENTIALS_ENCRYPTION_KEYS;
    env.CREDENTIALS_ENCRYPTION_KEYS = undefined;
    await expect(sealToken('t', ann)).rejects.toThrow('CREDENTIALS_ENCRYPTION_KEYS');
    env.CREDENTIALS_ENCRYPTION_KEYS = keys;
  });

  it('are rewritten encrypted once, and still read the same', async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, access_token text, refresh_token text);
      CREATE TABLE mail0_account (id text PRIMARY KEY, access_token text, refresh_token text);
      INSERT INTO mail0_connection VALUES ('g', 'ann', 'ann@x.test', 'ya29.a', '1//r'),
        ('h', 'ann', 'h@x.test', 'cloudflare:hosted', 'cloudflare:hosted'), ('off', 'ann', 'o@x.test', NULL, NULL);
      INSERT INTO mail0_account VALUES ('a', 'ya29.a', '1//r'), ('z', NULL, NULL);`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    expect(await sealStoredTokens(db)).toBe(4);
    expect(await sealStoredTokens(db)).toBe(0);

    const { rows } = await pg.query<Record<string, string | null>>(
      'SELECT * FROM mail0_connection ORDER BY id',
    );
    expect(rows[0]!.refresh_token).toMatch(/^enc:1:/);
    expect(await openToken(rows[0]!.access_token!, ann)).toBe('ya29.a');
    expect(await openToken(rows[0]!.refresh_token!, ann)).toBe('1//r');
    expect(rows[1]!.access_token).toBe('cloudflare:hosted');
    expect(rows[2]!.access_token).toBeNull();

    const [copy] = (
      await pg.query<Record<string, string>>("SELECT * FROM mail0_account WHERE id = 'a'")
    ).rows;
    const ctx = {
      options: { account: { encryptOAuthTokens: true } },
      secretConfig: env.BETTER_AUTH_SECRET,
    } as never;
    expect(copy!.refresh_token).not.toContain('1//r');
    expect(await decryptOAuthToken(copy!.refresh_token!, ctx)).toBe('1//r');
    await pg.close();
  }, 60_000);
});
