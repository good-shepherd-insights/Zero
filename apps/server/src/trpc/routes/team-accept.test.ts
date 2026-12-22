import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';
import { join } from 'node:path';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;

// Zitadel, reached through the private service: records each call and answers with `answer`.
const zitadelCalls: { url: string; body: unknown; auth: string | null }[] = [];
let answer = () => Response.json({});
vi.mock('../../env', () => ({
  env: {
    ZITADEL_ISSUER: 'https://id.test',
    ZITADEL_CLIENT_ID: 'client',
    ZITADEL_CLIENT_SECRET: 'secret',
    ZITADEL_PROJECT_ID: 'project',
    ZITADEL_CLOCK_SKEW_SECONDS: '5',
    ZITADEL_SESSION_SECONDS: '43200',
    ZITADEL_SERVICE_TOKEN: 'invites-token',
    ZITADEL_PRIVATE: {
      fetch: async (url: string, init: RequestInit) => {
        zitadelCalls.push({
          url,
          body: JSON.parse(String(init.body)),
          auth: new Headers(init.headers).get('authorization'),
        });
        return answer();
      },
    },
  },
}));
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
const openMailbox = vi.fn(async () => {});
// The real providers (team.remove keeps only mailboxes a business holds), opening through the mock.
vi.mock('../../lib/mail-providers', async (actual) => {
  const real = await actual<typeof import('../../lib/mail-providers')>();
  return {
    ...real,
    findMailProvider: (id: string) => {
      const provider = real.findMailProvider(id);
      return provider && { ...provider, openMailbox };
    },
  };
});

/** The archive half of a move: what these tests watch and fail. */
const archive = vi.fn();
vi.mock('../../lib/chat-attachments', async (actual) => ({
  ...(await actual<typeof import('../../lib/chat-attachments')>()),
  moveWithoutChats: async (
    { connectionIds, userId, name }: { connectionIds: string[]; userId: string; name: string },
    move: () => Promise<unknown>,
  ) => {
    for (const id of connectionIds) await archive(id, userId, name);
    return move();
  },
}));

const internalAdapter = {
  createUser: vi.fn(async () => ({ id: 'made' })),
  linkAccount: vi.fn(async () => {
    await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      VALUES ('made', 'New', 'new@home.test', true, now(), now()) ON CONFLICT DO NOTHING;
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
      VALUES ('acc', 'inv', 'zitadel', 'made', now(), now())`);
    return {};
  }),
};
const auth = { $context: Promise.resolve({ internalAdapter }), $ERROR_CODES: {} };
const { teamRouter } = await import('./team');
const accept = (password = 'A-password1!', id = 'inv') =>
  teamRouter
    .createCaller({
      c: {
        var: { auth },
        req: { raw: new Request('http://app.test'), header: () => '203.0.113.1' },
        res: new Response(),
        env: {},
        header: vi.fn(),
      },
    } as never)
    .accept({ id, name: 'New Person', password });

const migrations = join(__dirname, '../../db/migrations');
beforeAll(async () => {
  for (const file of readdirSync(migrations)
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await pg.exec(readFileSync(join(migrations, file), 'utf8'));
  await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      VALUES ('ann', 'Ann', 'ann@acme.test', true, now(), now());
    INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('biz', 'acme.test', 'acme.test', now());
    INSERT INTO mail0_zitadel_organization (zitadel_org_id, organization_id) VALUES ('zorg', 'biz');
    INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('acme.test', 'biz', 'cloudflare');
    INSERT INTO mail0_invitation (id, organization_id, email, role, status, expires_at, inviter_id, send_to)
      VALUES ('inv', 'biz', 'new@acme.test', 'admin', 'pending', now() + interval '1 day', 'ann', 'new@home.test');`);
});
beforeEach(() => {
  vi.clearAllMocks();
  zitadelCalls.length = 0;
  answer = () => Response.json({});
});
afterAll(() => pg.close());

describe('team.accept', () => {
  it("refuses a password Zitadel rejects, with Zitadel's reason, before anything is made", async () => {
    answer = () =>
      Response.json(
        { code: 'invalid_argument', message: 'Password must contain a symbol' },
        { status: 400 },
      );
    await expect(accept('weak')).rejects.toMatchObject({
      reason: 'passwordRejected',
      detail: 'Password must contain a symbol',
    });
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
    expect(openMailbox).not.toHaveBeenCalled();
  });

  it("makes the Zitadel login in the business's organization with the invite's role, then the account it signs in to", async () => {
    expect(await accept()).toEqual({ address: 'new@acme.test' });
    expect(zitadelCalls.map((c) => c.url)).toEqual([
      'http://id.test/zitadel.user.v2.UserService/CreateUser',
      'http://id.test/zitadel.authorization.v2.AuthorizationService/CreateAuthorization',
    ]);
    expect(zitadelCalls.every((c) => c.auth === 'Bearer invites-token')).toBe(true);
    expect(zitadelCalls[0]?.body).toMatchObject({
      organizationId: 'zorg',
      userId: 'inv',
      username: 'new@acme.test',
      human: {
        email: { email: 'new@home.test', isVerified: true },
        profile: { givenName: 'New', familyName: 'Person' },
      },
    });
    expect(zitadelCalls[1]?.body).toEqual({
      userId: 'inv',
      projectId: 'project',
      organizationId: 'zorg',
      roleKeys: ['admin'],
    });
    expect(internalAdapter.linkAccount).toHaveBeenCalledWith({
      userId: 'made',
      providerId: 'zitadel',
      accountId: 'inv',
    });
    expect(openMailbox).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'made', address: 'new@acme.test' }),
    );
    const [invite] = (
      await pg.query<{ status: string }>("SELECT status FROM mail0_invitation WHERE id = 'inv'")
    ).rows;
    expect(invite?.status).toBe('accepted');
  });

  it('a retry after a failure part way reuses the login and account already made', async () => {
    await pg.exec("UPDATE mail0_invitation SET status = 'pending' WHERE id = 'inv'");
    answer = () => Response.json({ code: 'already_exists' }, { status: 409 });
    await accept();
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
    expect(openMailbox).toHaveBeenCalledWith(expect.objectContaining({ userId: 'made' }));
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
    archive.mockImplementationOnce(async () => void seen.push(await holder(), await handovers()));
    // Past the handover it signs out and removes the member, which this test doesn't wire.
    await remove().catch(() => {});
    expect(archive.mock.calls).toEqual([['bo-box', 'bo', 'removal-m-bo']]);
    expect(seen).toEqual(['bo', 0]);
    expect(await holder()).toBe('ann');
  });

  it('stops before the mailbox moves when the archive fails, so the removal can be retried', async () => {
    await pg.exec(
      "UPDATE mail0_connection SET user_id = 'bo' WHERE id = 'bo-box'; DELETE FROM mail0_handover",
    );
    archive.mockRejectedValueOnce(new Error('r2 down'));
    await expect(remove()).rejects.toThrow('r2 down');
    expect(await holder()).toBe('bo');
    expect(await handovers()).toBe(0);
  });
});

describe('deleting an account in a business', async () => {
  const { handOverMailboxes, mailboxHeirs, mailboxesKeptByBusiness } = await import(
    '../../lib/teams/leave'
  );
  const role = (id: string, to: string) =>
    pg.exec(`UPDATE mail0_member SET role = '${to}' WHERE user_id = '${id}'`);

  beforeAll(() =>
    pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('cy', 'Cy', 'cy@acme.test', true, now(), now());
      INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
        VALUES ('m-cy', 'biz', 'cy', 'member', now());
      INSERT INTO mail0_connection (id, user_id, email, provider_id, scope, expires_at, created_at, updated_at)
        VALUES ('cy-box', 'cy', 'cy@acme.test', 'cloudflare', '', now(), now(), now()),
          ('cy-own', 'cy', 'cy@gmail.test', 'google', '', now(), now(), now());`),
  );

  it('lets a member delete only their own mailbox, and an admin the business one too', async () => {
    expect(await mailboxesKeptByBusiness(db, 'cy')).toEqual(['cy-box']);
    await role('cy', 'admin');
    expect(await mailboxesKeptByBusiness(db, 'cy')).toEqual([]);
    await role('cy', 'member');
  });

  it('gives the business mailbox to an admin and leaves only their own to delete', async () => {
    const heirs = await mailboxHeirs(db, 'cy');
    expect(heirs).toMatchObject([{ organizationId: 'biz', adminId: 'ann' }]);
    await handOverMailboxes(db, heirs[0]!);
    const { rows } = await pg.query(
      "SELECT id, user_id FROM mail0_connection WHERE id LIKE 'cy-%' ORDER BY id",
    );
    expect(rows).toEqual([
      { id: 'cy-box', user_id: 'ann' },
      { id: 'cy-own', user_id: 'cy' },
    ]);
    expect(await mailboxHeirs(db, 'cy')).toEqual([]);
  });

  it('refuses while no one else could run the business', async () => {
    await pg.exec("UPDATE mail0_connection SET user_id = 'cy' WHERE id = 'cy-box'");
    await role('ann', 'member');
    await expect(mailboxHeirs(db, 'cy')).rejects.toMatchObject({ reason: 'businessNeedsAdmin' });
    await role('ann', 'admin');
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
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ('acc2', 'inv2', 'zitadel', 'made2', now(), now());
      INSERT INTO mail0_invitation (id, organization_id, email, role, status, expires_at, inviter_id, send_to)
        VALUES ('inv2', 'biz', 'next@acme.test', 'member', 'pending', now() + interval '1 day', 'ann', 'next@home.test');`),
  );

  it("archives the admin's chats under the admin's id before the mailbox moves to the new member", async () => {
    await hold('ann');
    const seen: unknown[] = [];
    archive.mockImplementationOnce(async () => void seen.push(await holder()));
    await accept('A-password1!', 'inv2');
    expect(archive.mock.calls).toEqual([['old-box', 'ann', 'takeover-inv2']]);
    expect(seen).toEqual(['ann']);
    expect(await holder()).toBe('made2');
  });

  it('stops before the mailbox moves when the archive fails, so the accept can be retried', async () => {
    await hold('ann');
    archive.mockRejectedValueOnce(new Error('r2 down'));
    await expect(accept('A-password1!', 'inv2')).rejects.toThrow('r2 down');
    expect(await holder()).toBe('ann');
  });

  it("never archives the new member's own chats, when a raced accept already gave it to them", async () => {
    await hold('made2');
    await accept('A-password1!', 'inv2').catch(() => {});
    expect(archive).not.toHaveBeenCalled();
  });
});
