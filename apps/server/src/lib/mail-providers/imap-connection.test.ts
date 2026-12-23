import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';

const pg = new PGlite();
const db = drizzle(pg, { schema });
let full = false;
vi.mock('../../env', () => ({
  env: { CREDENTIALS_ENCRYPTION_KEYS: `1:${btoa('k'.repeat(32))}` },
}));
vi.mock('../server-utils', () => ({ withDb: (run: (d: unknown) => unknown) => run(db) }));
vi.mock('../usage', async (actual) => {
  class MailboxLimitError extends Error {}
  return {
    MailboxLimitError,
    lockMailboxes: (await actual<typeof import('../usage')>()).lockMailboxes,
    assertMailboxAllowance: vi.fn(async () => {
      if (full) throw new MailboxLimitError();
    }),
  };
});
const { upsertImapConnection } = await import('./imap-connection');
const { assertMailboxAllowance } = await import('../usage');
const { CredentialCipher } = await import('../crypto/credentials');

const settings = {
  imapHost: 'imap.mail.test',
  imapPort: 993,
  imapSecurity: 'tls' as const,
  imapUsername: 'ann@mail.test',
  smtpHost: 'smtp.mail.test',
  smtpPort: 465,
  smtpSecurity: 'tls' as const,
  smtpUsername: 'ann@mail.test',
  authMethod: 'password' as const,
  oauthProvider: null,
};
const connect = (email: string, secret = 'pw-1') =>
  upsertImapConnection('ann', {
    email,
    name: 'Ann',
    secret,
    accessToken: 'imap:password',
    settings,
  });
/** The stored secret, opened under the id of the row it is stored for. */
const storedSecret = async () => {
  const [row] = (
    await pg.query<{ id: string; ciphertext: string; iv: string; key_version: number }>(
      `SELECT connection_id AS id, encrypted_secret AS ciphertext, iv, key_version
        FROM mail0_connection_imap`,
    )
  ).rows;
  return new CredentialCipher(`1:${btoa('k'.repeat(32))}`).decrypt(
    { ciphertext: row!.ciphertext, iv: row!.iv, keyVersion: row!.key_version },
    row!.id,
  );
};
const imapIds = async () =>
  (await rows()).connections.filter((c) => c.provider_id === 'imap').map((c) => c.id);
const rows = async () => ({
  connections: (
    await pg.query<{ id: string; provider_id: string; name: string | null }>(
      'SELECT id, provider_id, name FROM mail0_connection ORDER BY id',
    )
  ).rows,
  imap: (
    await pg.query<{ connection_id: string }>('SELECT connection_id FROM mail0_connection_imap')
  ).rows,
});

describe('connecting an IMAP mailbox', () => {
  beforeEach(async () => {
    full = false;
    vi.mocked(assertMailboxAllowance).mockClear();
    await pg.exec(`DROP TABLE IF EXISTS mail0_connection_imap; DROP TABLE IF EXISTS mail0_connection;
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text,
        access_token text, refresh_token text, scope text NOT NULL DEFAULT '', provider_id text NOT NULL,
        expires_at timestamp NOT NULL DEFAULT now(), created_at timestamp NOT NULL, updated_at timestamp NOT NULL,
        mail_type text, UNIQUE (user_id, email));
      CREATE TABLE mail0_connection_imap (connection_id text PRIMARY KEY REFERENCES mail0_connection(id) ON DELETE CASCADE,
        imap_host text NOT NULL, imap_port integer NOT NULL, imap_security text NOT NULL, imap_username text NOT NULL,
        smtp_host text NOT NULL, smtp_port integer NOT NULL, smtp_security text NOT NULL, smtp_username text NOT NULL,
        auth_method text NOT NULL, oauth_provider text, encrypted_secret text NOT NULL, iv text NOT NULL,
        key_version integer NOT NULL, server_saves_sent boolean NOT NULL DEFAULT false, capabilities jsonb,
        status text NOT NULL DEFAULT 'active', last_error text, last_sync_at timestamp,
        created_at timestamp NOT NULL, updated_at timestamp NOT NULL);
      INSERT INTO mail0_connection (id, user_id, email, provider_id, created_at, updated_at) VALUES
        ('gmail', 'ann', 'ann@gmail.test', 'google', now(), now());`);
  });

  it('refuses an address another provider holds, and writes nothing', async () => {
    expect(await connect('ann@gmail.test')).toEqual({ refused: 'addressOnOtherProvider' });
    expect(await rows()).toEqual({
      connections: [{ id: 'gmail', provider_id: 'google', name: null }],
      imap: [],
    });
  });

  it('refuses a new mailbox past the plan, and writes nothing', async () => {
    full = true;
    expect(await connect('ann@mail.test')).toEqual({ refused: 'mailboxLimit' });
    expect((await rows()).imap).toEqual([]);
    expect((await rows()).connections).toHaveLength(1);
  });

  it('adds a new mailbox, and reconnects it without asking the plan again', async () => {
    const first = await connect('ann@mail.test');
    expect(first).toMatchObject({ created: true });
    full = true;
    const again = await connect('ann@mail.test', 'pw-2');
    expect(again).toEqual({ id: (first as { id: string }).id, created: false });
    expect(assertMailboxAllowance).toHaveBeenCalledTimes(1);
    expect(await imapIds()).toEqual([(first as { id: string }).id]);
    // The newer secret, sealed under the row's own id, so the mailbox can open it.
    expect(await storedSecret()).toBe('pw-2');
  });

  // PGlite runs one transaction at a time, so this pins the order, not the race: real Postgres
  // needs the lock in upsertImapConnection for the second to find the first's row.
  it('a second connect of a new address sent with the first updates its mailbox', async () => {
    const both = await Promise.all([
      connect('ann@mail.test', 'pw-a'),
      connect('ann@mail.test', 'pw-b'),
    ]);
    expect(both.map((r) => 'created' in r && r.created).sort()).toEqual([false, true]);
    expect(await imapIds()).toHaveLength(1);
    expect(['pw-a', 'pw-b']).toContain(await storedSecret());
  });
});
