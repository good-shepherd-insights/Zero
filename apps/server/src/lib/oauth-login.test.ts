import { beforeEach, describe, expect, it, vi } from 'vitest';
import { symmetricEncrypt } from 'better-auth/crypto';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../db/schema';
import { eq } from 'drizzle-orm';
import type { DB } from '../db';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
const secret = 'a-secret-for-this-test-only-0123456789';
vi.mock('../env', () => ({
  env: {
    CREDENTIALS_ENCRYPTION_KEYS: `1:${btoa('k'.repeat(32))}`,
    BETTER_AUTH_SECRET: 'a-secret-for-this-test-only-0123456789',
  },
}));
vi.mock('./server-utils', () => ({ withDb: (run: (d: unknown) => unknown) => run(db) }));
const revokeToken = vi.fn(async (_token: string) => true);
vi.mock('./mail-providers', () => ({
  findMailProvider: (id: string) =>
    id === 'google' ? { oauthDriver: () => ({ revokeToken }) } : {},
}));
const { endLogin, saveLogin } = await import('./oauth-login');
const { openToken, replaceLogin } = await import('./crypto/stored-tokens');

const login = (userId: string, email: string, refreshToken: string, providerId = 'google') =>
  saveLogin(db, {
    userId,
    email,
    providerId,
    refreshToken,
    accessToken: 'a',
    scope: '',
    expiresAt: new Date(),
  });
const mailboxes = () => db.query.connection.findMany();
const copies = async () =>
  (await db.select({ id: schema.account.id }).from(schema.account)).map((row) => row.id).sort();
const copy = async (id: string, userId: string, token: string) =>
  pg.query(
    `INSERT INTO mail0_account (id, account_id, provider_id, user_id, refresh_token, created_at, updated_at)
       VALUES ($1, $1, $2, $3, $4, now(), now())`,
    [
      id,
      id === 'z' ? 'zitadel' : 'google',
      userId,
      await symmetricEncrypt({ key: secret, data: token }),
    ],
  );
/** Removes the mailbox at `email` the way Settings does: its row, then its login. */
const remove = async (userId: string, email: string) => {
  const mailbox = (await mailboxes()).find((m) => m.userId === userId && m.email === email)!;
  await db.delete(schema.connection).where(eq(schema.connection.id, mailbox.id));
  await endLogin(mailbox);
};

describe('the login behind a mailbox', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await pg.exec(`DROP TABLE IF EXISTS mail0_connection, mail0_account;
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text,
        access_token text, refresh_token text, scope text, provider_id text NOT NULL, expires_at timestamp, created_at timestamp, updated_at timestamp,
        mail_type text, UNIQUE (user_id, email));
      CREATE TABLE mail0_account (id text PRIMARY KEY, account_id text, provider_id text, user_id text, access_token text, refresh_token text, id_token text,
        access_token_expires_at timestamp, refresh_token_expires_at timestamp, scope text, password text, created_at timestamp, updated_at timestamp);`);
    await copy('z', 'ann', 'sign-in');
  });

  it("never replaces another provider's mailbox on the same address", async () => {
    await login('ann', 'ann@acme.test', 'hosted', 'cloudflare');
    expect(await login('ann', 'ann@acme.test', 'gmail')).toEqual([]);
    const [mailbox] = await mailboxes();
    expect(await openToken(mailbox!.refreshToken!, mailbox!)).toBe('hosted');
    // The same provider's new login does replace the old one.
    expect(await login('ann', 'ann@acme.test', 'newer', 'cloudflare')).toEqual([
      { id: mailbox!.id },
    ]);
  });

  it('is replaced in the mailbox and its copy, unless the mailbox got another login since', async () => {
    await login('ann', 'one@gmail.test', 'r1');
    await login('ann', 'two@gmail.test', 'r2');
    await copy('one', 'ann', 'r1');
    await copy('two', 'ann', 'r2');
    const one = (await mailboxes()).find((m) => m.email === 'one@gmail.test')!;
    const token = async () => {
      const row = (await mailboxes()).find((m) => m.id === one.id)!;
      return openToken(row.refreshToken!, row);
    };
    expect(await replaceLogin(db, one, 'r1', 'r1b')).toBe('r1b');
    expect(await token()).toBe('r1b');
    await login('ann', 'one@gmail.test', 'reconnected');
    expect(await replaceLogin(db, one, 'r1b', 'r1c')).toBe('reconnected');
    expect(await token()).toBe('reconnected');
    // Its copy followed each time, so removing the mailbox finds and removes it.
    await login('ann', 'one@gmail.test', 'r1c');
    await remove('ann', 'one@gmail.test');
    expect(await copies()).toEqual(['two', 'z']);
  });

  it("goes with its mailbox and is revoked, leaving other mailboxes' logins and the sign-in", async () => {
    await login('ann', 'one@gmail.test', 'r1');
    await login('ann', 'two@gmail.test', 'r2');
    await copy('one', 'ann', 'r1');
    await copy('two', 'ann', 'r2');
    await copy('bo', 'bo', 'r1');
    await remove('ann', 'one@gmail.test');
    expect(await copies()).toEqual(['bo', 'two', 'z']);
    expect(revokeToken.mock.calls).toEqual([['r1']]);
    await remove('ann', 'two@gmail.test');
    expect(await copies()).toEqual(['bo', 'z']);
  });

  it('is not revoked while someone else here still uses the address', async () => {
    await login('ann', 'shared@gmail.test', 'r1');
    await login('bo', 'shared@gmail.test', 'r2');
    await copy('ann', 'ann', 'r1');
    await remove('ann', 'shared@gmail.test');
    expect(await copies()).toEqual(['z']);
    expect(revokeToken).not.toHaveBeenCalled();
  });
});
