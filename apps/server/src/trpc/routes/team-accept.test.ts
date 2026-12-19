import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';
import { join } from 'node:path';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/rate-limit-store', async (actual) => ({
  ...(await actual<typeof import('../../lib/rate-limit-store')>()),
  durableObjectStore: { limit: async () => ({ success: true, limit: 1, remaining: 1, reset: 0 }) },
}));
vi.mock('../../lib/server-utils', () => ({
  getZeroAgent: vi.fn(),
  getZeroDB: vi.fn(),
  withDb: <T>(run: (db: DB) => Promise<T>) => run(db),
}));

const archiveMailboxChats = vi.fn();
vi.mock('../../lib/chat-attachments', async (actual) => ({
  ...(await actual<typeof import('../../lib/chat-attachments')>()),
  archiveMailboxChats,
}));

const internalAdapter = {
  createUser: vi.fn(async () => ({ id: 'made' })),
  linkAccount: vi.fn(async () => ({})),
  deleteUser: vi.fn(async () => {}),
};
const options: { emailAndPassword?: { requireEmailVerification: boolean } } = {};
const signInEmail = vi.fn(async () => new Response(null, { status: 401 }));
const auth = {
  $context: Promise.resolve({
    internalAdapter,
    options,
    password: { hash: async () => 'hash' },
  }),
  api: { signInEmail },
  $ERROR_CODES: {},
};
const { teamRouter } = await import('./team');
const acceptInvitation = vi.fn(async () => ({}));
auth.api = { signInEmail, acceptInvitation } as never;
const accept = (sessionUser?: { id: string }, password: string | null = 'a-password', id = 'inv') =>
  teamRouter
    .createCaller({
      sessionUser,
      c: {
        var: { auth },
        req: { raw: new Request('http://app.test'), header: () => '203.0.113.1' },
        res: new Response(),
        env: {},
        header: vi.fn(),
      },
    } as never)
    .accept({ id, name: 'New', password: password ?? undefined });

const migrations = join(__dirname, '../../db/migrations');
beforeAll(async () => {
  for (const file of readdirSync(migrations)
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await pg.exec(readFileSync(join(migrations, file), 'utf8'));
  await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      VALUES ('ann', 'Ann', 'ann@acme.test', true, now(), now());
    INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('biz', 'acme.test', 'acme.test', now());
    INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('acme.test', 'biz', 'cloudflare');
    INSERT INTO mail0_invitation (id, organization_id, email, role, status, expires_at, inviter_id)
      VALUES ('inv', 'biz', 'new@acme.test', 'member', 'pending', now() + interval '1 day', 'ann');`);
});
beforeEach(() => vi.clearAllMocks());
afterAll(() => pg.close());

describe('team.accept', () => {
  it('makes the account and its password, and removes the account if the password fails', async () => {
    internalAdapter.linkAccount.mockRejectedValueOnce(new Error('link failed'));
    await expect(accept()).rejects.toThrow('link failed');
    expect(internalAdapter.createUser).toHaveBeenCalledTimes(1);
    expect(internalAdapter.deleteUser).toHaveBeenCalledWith('made');
  });

  it('never sets a password on an account the address already has: it must sign in with its own', async () => {
    await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      VALUES ('old', 'Old', 'new@acme.test', true, now(), now())`);
    await expect(accept()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
    expect(internalAdapter.linkAccount).not.toHaveBeenCalled();
    expect(signInEmail).toHaveBeenCalledWith(
      expect.objectContaining({ body: { email: 'new@acme.test', password: 'a-password' } }),
    );
  });

  it("accepts without a password when signed in as the address's own account", async () => {
    // Past the accept it opens the mailbox, which this test doesn't wire: the accept is what counts.
    await accept({ id: 'old' }, null).catch(() => {});
    expect(signInEmail).not.toHaveBeenCalled();
    expect(acceptInvitation).toHaveBeenCalledWith(
      expect.objectContaining({ body: { invitationId: 'inv' } }),
    );
  });

  it('asks for a password before making anything, when not signed in', async () => {
    await pg.exec("DELETE FROM mail0_user WHERE id = 'old'");
    await expect(accept(undefined, null)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
  });

  it('keeps an unverified stray account when the accept has no password and no session', async () => {
    options.emailAndPassword = { requireEmailVerification: true };
    await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      VALUES ('stray', 'Stray', 'new@acme.test', false, now() - interval '30 days', now())`);
    await expect(accept(undefined, null)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const left = await pg.query("SELECT id FROM mail0_user WHERE id = 'stray'");
    expect(left.rows).toHaveLength(1);
    delete options.emailAndPassword;
  });
});

describe('team.remove', () => {
  const remove = () =>
    teamRouter
      .createCaller({ sessionUser: { id: 'ann' }, c: { var: { auth } } } as never)
      .remove({ organizationId: 'biz', memberId: 'm-bo' });
  const holder = async () =>
    (
      await pg.query<{ user_id: string }>(
        "SELECT user_id FROM mail0_connection WHERE id = 'bo-box'",
      )
    ).rows[0]?.user_id;
  const handovers = async () => (await pg.query('SELECT 1 FROM mail0_handover')).rows.length;

  beforeAll(() =>
    pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('bo', 'Bo', 'bo@acme.test', true, now(), now());
      INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
        VALUES ('m-ann', 'biz', 'ann', 'admin', now()), ('m-bo', 'biz', 'bo', 'member', now());
      INSERT INTO mail0_connection (id, user_id, email, provider_id, scope, expires_at, created_at, updated_at)
        VALUES ('bo-box', 'bo', 'bo@acme.test', 'cloudflare', '', now(), now(), now());`),
  );

  it("archives the member's chats under their own id before the mailbox moves to the admin", async () => {
    const seen: unknown[] = [];
    archiveMailboxChats.mockImplementationOnce(
      async () => void seen.push(await holder(), await handovers()),
    );
    // Past the handover it signs out and removes the member, which this test doesn't wire.
    await remove().catch(() => {});
    expect(archiveMailboxChats.mock.calls).toEqual([['bo-box', 'bo', 'removal-m-bo']]);
    expect(seen).toEqual(['bo', 0]);
    expect(await holder()).toBe('ann');
  });

  it('stops before the mailbox moves when the archive fails, so the removal can be retried', async () => {
    await pg.exec(
      "UPDATE mail0_connection SET user_id = 'bo' WHERE id = 'bo-box'; DELETE FROM mail0_handover",
    );
    archiveMailboxChats.mockRejectedValueOnce(new Error('r2 down'));
    await expect(remove()).rejects.toThrow('r2 down');
    expect(await holder()).toBe('bo');
    expect(await handovers()).toBe(0);
  });
});

describe('team.accept of a held mailbox', () => {
  const holder = async () =>
    (
      await pg.query<{ user_id: string }>(
        "SELECT user_id FROM mail0_connection WHERE id = 'old-box'",
      )
    ).rows[0]?.user_id;
  const hold = (by: string) =>
    pg.exec(`UPDATE mail0_connection SET user_id = '${by}' WHERE id = 'old-box';
      INSERT INTO mail0_handover (connection_id, organization_id) VALUES ('old-box', 'biz')
        ON CONFLICT DO NOTHING;`);

  beforeAll(() =>
    pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('made2', 'Next', 'next@acme.test', true, now(), now());
      INSERT INTO mail0_connection (id, user_id, email, provider_id, scope, expires_at, created_at, updated_at)
        VALUES ('old-box', 'ann', 'next@acme.test', 'cloudflare', '', now(), now(), now());
      INSERT INTO mail0_invitation (id, organization_id, email, role, status, expires_at, inviter_id)
        VALUES ('inv2', 'biz', 'next@acme.test', 'member', 'pending', now() + interval '1 day', 'ann');`),
  );
  beforeEach(() => signInEmail.mockResolvedValue(new Response(null, { status: 200 })));
  afterAll(() => signInEmail.mockResolvedValue(new Response(null, { status: 401 })));

  it("archives the admin's chats under the admin's id before the mailbox moves to the new member", async () => {
    await hold('ann');
    const seen: unknown[] = [];
    archiveMailboxChats.mockImplementationOnce(async () => void seen.push(await holder()));
    await accept(undefined, 'a-password', 'inv2');
    expect(archiveMailboxChats.mock.calls).toEqual([['old-box', 'ann', 'takeover-inv2']]);
    expect(seen).toEqual(['ann']);
    expect(await holder()).toBe('made2');
  });

  it('stops before the mailbox moves when the archive fails, so the accept can be retried', async () => {
    await hold('ann');
    archiveMailboxChats.mockRejectedValueOnce(new Error('r2 down'));
    await expect(accept(undefined, 'a-password', 'inv2')).rejects.toThrow('r2 down');
    expect(await holder()).toBe('ann');
  });

  it("never archives the new member's own chats, when a raced accept already gave it to them", async () => {
    await hold('made2');
    await accept(undefined, 'a-password', 'inv2').catch(() => {});
    expect(archiveMailboxChats).not.toHaveBeenCalled();
  });
});
