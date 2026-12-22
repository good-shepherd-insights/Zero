import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';

const pg = new PGlite();
const db = drizzle(pg, { schema });
const profile = vi.fn();
vi.mock('../../env', () => ({
  env: {
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 'secret',
    CREDENTIALS_ENCRYPTION_KEYS: `1:${btoa('k'.repeat(32))}`,
  },
}));
vi.mock('../server-utils', () => ({ withDb: (run: (d: unknown) => unknown) => run(db) }));
vi.mock('../gmail-quota-auth', () => ({
  GmailQuotaAuth: class {
    setCredentials() {}
  },
}));
vi.mock('../mail-asset-cache', () => ({ MailAssetCache: class {} }));
vi.mock('@googleapis/gmail', () => ({
  gmail: () => ({ users: { getProfile: profile } }),
}));
vi.mock('@googleapis/people', () => ({
  people: () => ({ people: { get: profile } }),
}));
const { sealToken } = await import('../crypto/stored-tokens');
const { GoogleMailManager } = await import('./google');

const rows = async () =>
  (
    await pg.query<{ id: string; linked: boolean }>(
      'SELECT id, refresh_token IS NOT NULL AS linked FROM mail0_connection ORDER BY id',
    )
  ).rows;
const refused = (email: string, refreshToken = 'r1') =>
  new GoogleMailManager({
    auth: { userId: 'ann', email, accessToken: 'a', refreshToken },
  })
    .getUserInfo()
    .catch((error: Error) => error.message);

describe('a login Google refuses', () => {
  beforeEach(async () => {
    profile.mockReset().mockRejectedValue(new Error('invalid_grant'));
    const owner = { userId: 'ann', email: 'ann@gmail.test' };
    await pg.exec(`DROP TABLE IF EXISTS mail0_connection;
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text,
        access_token text, refresh_token text, scope text, provider_id text NOT NULL, expires_at timestamp, created_at timestamp, updated_at timestamp);
      INSERT INTO mail0_connection (id, user_id, email, provider_id, access_token, refresh_token) VALUES
        ('gmail', 'ann', 'ann@gmail.test', 'google', 'x', '${await sealToken('r1', owner)}'),
        ('work', 'ann', 'ann@acme.test', 'cloudflare', 'cloudflare:hosted', 'cloudflare:hosted');`);
  });

  it('marks its own mailbox for reconnect; no mailbox is ever deleted', async () => {
    expect(await refused('ann@gmail.test')).toContain('invalid_grant');
    expect(await rows()).toEqual([
      { id: 'gmail', linked: false },
      { id: 'work', linked: true },
    ]);
  });

  it('touches none while linking a new account, or once the mailbox has a newer login', async () => {
    await refused('');
    await refused('ann@acme.test');
    await refused('ann@gmail.test', 'r0');
    expect((await rows()).every((row) => row.linked)).toBe(true);
    expect(await rows()).toHaveLength(2);
  });
});
