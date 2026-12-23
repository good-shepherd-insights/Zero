import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';
import { join } from 'node:path';

const pg = new PGlite();
/** Every query sent, for what only its text shows (locks: PGlite has one connection to race on). */
const queries: string[] = [];
/** Those sent outside withFreshDb, which Hyperdrive may answer from its cache. */
const cacheable: string[] = [];
let fresh = false;
const logger = {
  logQuery: (query: string) => {
    queries.push(query);
    if (!fresh) cacheable.push(query);
  },
};
const db = drizzle(pg, { schema, logger }) as unknown as DB;

// Zitadel, reached through the private service: records each call and answers with `answer`.
const zitadelCalls: { url: string; body: unknown; auth: string | null }[] = [];
const photos = {
  list: vi.fn(
    async ({
      prefix,
    }: {
      prefix: string;
    }): Promise<{ objects: { key: string; customMetadata?: Record<string, string> }[] }> => ({
      objects: [{ key: `${prefix}1` }],
    }),
  ),
  delete: vi.fn(async (_keys: string[]) => {}),
};
const readSenderName = vi.fn(async () => {});
const forgetHolder = vi.fn(async () => {});
/** Zitadel for a service user who manages the business: asked for anyone there, it shows someone. */
const managed = (url: string, body: { query?: { limit?: number } }) =>
  Response.json(url.endsWith('/ListUsers') && body.query?.limit === 1 ? { result: [{}] } : {});
let answer: (...call: Parameters<typeof managed>) => Response = managed;
vi.mock('../../env', () => ({
  env: {
    THREADS_BUCKET: photos,
    ZITADEL_ISSUER: 'https://id.test',
    ZITADEL_CLIENT_ID: 'client',
    ZITADEL_CLIENT_SECRET: 'secret',
    ZITADEL_PROJECT_ID: 'project',
    ZITADEL_CLOCK_SKEW_SECONDS: '5',
    ZITADEL_SESSION_SECONDS: '43200',
    ZITADEL_SERVICE_TOKEN: 'invites-token',
    ZITADEL_PRIVATE: {
      fetch: async (url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body));
        zitadelCalls.push({ url, body, auth: new Headers(init.headers).get('authorization') });
        return answer(url, body);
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
  getZeroAgent: async () => ({ scheduleWipe, readSenderName, forgetHolder }),
  getZeroDB: vi.fn(),
  withDb: <T>(run: (db: DB) => Promise<T>) => run(db),
  withFreshDb: async <T>(run: (db: DB) => Promise<T>) => {
    fresh = true;
    return db.transaction(run as never).finally(() => (fresh = false)) as Promise<T>;
  },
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
const clearChatArchive = vi.fn(async () => {});
/** What a mailbox does when it is queued for its wipe, after it was listed for deletion. */
const scheduleWipe = vi.fn(async () => {});
vi.mock('../../lib/chat-attachments', async (actual) => ({
  ...(await actual<typeof import('../../lib/chat-attachments')>()),
  moveWithoutChats: async (
    { connectionIds, userId, name }: { connectionIds: string[]; userId: string; name: string },
    move: () => Promise<unknown>,
  ) => {
    for (const id of connectionIds) await archive(id, userId, name);
    return move();
  },
  clearChatArchive,
}));

const internalAdapter = {
  deleteUserSessions: vi.fn(async () => {}),
  createUser: vi.fn(async () => ({ id: 'made' })),
  linkAccount: vi.fn(async () => {
    await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      VALUES ('made', 'New', 'new@home.test', true, now(), now()) ON CONFLICT DO NOTHING;
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
      VALUES ('acc', 'inv', 'zitadel', 'made', now(), now())`);
    return {};
  }),
};
const auth = {
  $context: Promise.resolve({ internalAdapter }),
  $ERROR_CODES: {},
};
const { teamRouter } = await import('./team');
const caller = () =>
  teamRouter.createCaller({
    c: {
      var: { auth },
      req: { raw: new Request('http://app.test'), header: () => '203.0.113.1' },
      res: new Response(),
      env: {},
      header: vi.fn(),
    },
  } as never);
const accept = (password = 'A-password1!', id = 'inv') =>
  caller().accept({ id, name: 'New Person', password });
/** Joining with the login they have: no password. */
const joinWithLogin = () => caller().accept({ id: 'inv', name: 'New Person' });
const invitation = () => caller().invitation({ id: 'inv' });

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
  queries.length = 0;
  cacheable.length = 0;
  answer = managed;
});
afterAll(() => pg.close());

describe('team.accept', () => {
  const called = () => zitadelCalls.map((c) => c.url.split('/').pop());
  const reopen = () => pg.exec("UPDATE mail0_invitation SET status = 'pending' WHERE id = 'inv'");
  const login = (
    userId: string,
    email = {},
    username = 'new@acme.test',
    state = 'USER_STATE_ACTIVE',
  ) => ({
    userId,
    username,
    state,
    human: { email: { email: 'new@home.test', isVerified: true, ...email } },
  });
  const taken = () => Response.json({ code: 'already_exists' }, { status: 409 });
  /** Moves the account the earlier tests made off the invite's email while `run` runs. */
  const noAccountOnEmail = async (run: () => Promise<void>) => {
    await pg.exec("UPDATE mail0_user SET email = 'made@else.test' WHERE id = 'made'");
    await run().finally(() =>
      pg.exec("UPDATE mail0_user SET email = 'new@home.test' WHERE id = 'made'"),
    );
  };
  /** Zitadel holding these logins, where the invited username is taken. */
  const zitadelWith =
    (...result: unknown[]) =>
    (url: string) =>
      url.endsWith('/ListUsers')
        ? Response.json({ result })
        : url.endsWith('/CreateUser')
          ? taken()
          : Response.json({});

  it("refuses a password Zitadel rejects, with Zitadel's reason, before anything is made", async () => {
    answer = (url, body) =>
      url.endsWith('/CreateUser')
        ? Response.json(
            { code: 'invalid_argument', message: 'Password must contain a symbol' },
            { status: 400 },
          )
        : managed(url, body);
    await expect(accept('weak')).rejects.toMatchObject({
      reason: 'passwordRejected',
      detail: 'Password must contain a symbol',
    });
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
    expect(openMailbox).not.toHaveBeenCalled();
  });

  it('makes nothing for an invite to an address a mailbox got since as an extra one', async () => {
    await pg.exec(
      "INSERT INTO mail0_hosted_address (address, created_at) VALUES ('new@acme.test', now())",
    );
    await expect(accept()).rejects.toMatchObject({ reason: 'inviteGone' });
    expect(zitadelCalls).toEqual([]);
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
    await pg.exec('DELETE FROM mail0_hosted_address');
  });

  it("makes the Zitadel login in the business's organization with the invite's role, then the account it signs in to", async () => {
    expect(await accept()).toEqual({ address: 'new@acme.test' });
    expect(zitadelCalls.map((c) => c.url)).toEqual([
      'http://id.test/zitadel.user.v2.UserService/ListUsers',
      'http://id.test/zitadel.user.v2.UserService/CreateUser',
      'http://id.test/zitadel.authorization.v2.AuthorizationService/CreateAuthorization',
    ]);
    expect(zitadelCalls.every((c) => c.auth === 'Bearer invites-token')).toBe(true);
    expect(zitadelCalls[1]?.body).toMatchObject({
      organizationId: 'zorg',
      userId: 'inv',
      username: 'new@acme.test',
      human: {
        email: { email: 'new@home.test', isVerified: true },
        profile: { givenName: 'New', familyName: 'Person' },
      },
    });
    expect(zitadelCalls[2]?.body).toEqual({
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
    await reopen();
    answer = zitadelWith(login('inv'));
    await accept();
    expect(called()).toEqual(['ListUsers', 'CreateAuthorization']);
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
    expect(openMailbox).toHaveBeenCalledWith(expect.objectContaining({ userId: 'made' }));
  });

  it('gives someone invited back the login they had, in place of any role left on it, and never touches its password', async () => {
    await reopen();
    await pg.exec("UPDATE mail0_account SET account_id = 'old-login' WHERE id = 'acc'");
    const answers = zitadelWith(login('old-login'));
    answer = (url) =>
      url.endsWith('/CreateAuthorization')
        ? taken()
        : url.endsWith('/ListAuthorizations')
          ? Response.json({ authorizations: [{ id: 'left-over' }] })
          : answers(url);
    await accept('Another-password1!');
    expect(zitadelCalls[0]?.body).toEqual({
      queries: [
        { organizationIdQuery: { organizationId: 'zorg' } },
        { userNameQuery: { userName: 'new@acme.test', method: 'TEXT_QUERY_METHOD_EQUALS' } },
        { emailQuery: { emailAddress: 'new@home.test', method: 'TEXT_QUERY_METHOD_EQUALS' } },
      ],
    });
    expect(called()).toEqual([
      'ListUsers',
      'CreateAuthorization',
      'ListAuthorizations',
      'UpdateAuthorization',
    ]);
    expect(zitadelCalls[1]?.body).toMatchObject({ userId: 'old-login', roleKeys: ['admin'] });
    expect(zitadelCalls[3]?.body).toEqual({ id: 'left-over', roleKeys: ['admin'] });
    expect(JSON.stringify(zitadelCalls)).not.toContain('Another-password1!');
    expect(openMailbox).toHaveBeenCalledWith(expect.objectContaining({ userId: 'made' }));
  });

  it("leaves an owner's role in Zitadel as it is", async () => {
    await reopen();
    const answers = zitadelWith(login('old-login'));
    answer = (url) =>
      url.endsWith('/CreateAuthorization')
        ? taken()
        : url.endsWith('/ListAuthorizations')
          ? Response.json({ authorizations: [{ id: 'g', roles: [{ key: 'owner' }] }] })
          : answers(url);
    await accept();
    expect(called()).toEqual(['ListUsers', 'CreateAuthorization', 'ListAuthorizations']);
  });

  it('finishes when tried again after a failure once the role is given', async () => {
    await reopen();
    answer = zitadelWith(login('old-login'));
    openMailbox.mockRejectedValueOnce(new Error('mailbox down'));
    await expect(accept()).rejects.toThrow('mailbox down');
    expect(called()).toContain('CreateAuthorization');
    expect(await accept()).toEqual({ address: 'new@acme.test' });
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
  });

  it('keeps the role of someone already in the business', async () => {
    await reopen();
    await pg.exec(`INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
      VALUES ('m-made', 'biz', 'made', 'owner', now())`);
    answer = zitadelWith(login('old-login'));
    await accept();
    expect(called()).toEqual(['ListUsers']);
    await pg.exec("DELETE FROM mail0_member WHERE id = 'm-made'");
  });

  it.each([
    ['no login matches', []],
    ['its email is another', [login('other', { email: 'else@home.test' })]],
    ['its email is unverified', [login('other', { isVerified: false })]],
    ['its username is another', [login('other', {}, 'else@acme.test')]],
    ['it is deactivated', [login('other', {}, undefined, 'USER_STATE_INACTIVE')]],
  ])('refuses an address already taken when %s, and gives no one a role', (_why, found) =>
    noAccountOnEmail(async () => {
      await reopen();
      answer = zitadelWith(...found);
      await expect(accept()).rejects.toMatchObject({ reason: 'inviteAddressRegistered' });
      expect(called()).toEqual(['ListUsers', 'CreateUser']);
      expect(openMailbox).not.toHaveBeenCalled();
    }),
  );

  it('refuses an invite sent to an email that already has a Mail account, before Zitadel makes anything', async () => {
    await reopen();
    // An account of their own has the invite's email; no login in Zitadel matches.
    await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      VALUES ('theirs', 'Theirs', 'new@home.test', true, now(), now()) ON CONFLICT DO NOTHING`);
    const refused = await accept().catch((error: unknown) => error);
    // Nothing made in Zitadel: only the lookup.
    expect(called()).toEqual(['ListUsers']);
    expect(refused).toMatchObject({ reason: 'inviteEmailHasAccount' });
    // Without a password too: told at once, not asked to choose one first.
    await expect(joinWithLogin()).rejects.toMatchObject({ reason: 'inviteEmailHasAccount' });
    expect(internalAdapter.createUser).not.toHaveBeenCalled();
    expect(openMailbox).not.toHaveBeenCalled();
    await pg.exec("DELETE FROM mail0_user WHERE id = 'theirs'");
  });

  it('lets someone with their login join without a password, and changes nothing on the login', async () => {
    await reopen();
    answer = zitadelWith(login('old-login'));
    expect(await invitation()).toMatchObject({ open: true, hasLogin: true });
    zitadelCalls.length = 0;
    expect(await joinWithLogin()).toEqual({ address: 'new@acme.test' });
    // Found, then given the role: no CreateUser, no password or profile call.
    expect(called()).toEqual(['ListUsers', 'CreateAuthorization']);
    expect(zitadelCalls[1]?.body).toMatchObject({ userId: 'old-login', roleKeys: ['admin'] });
  });

  it('makes nothing without a password for someone with no login', () =>
    noAccountOnEmail(async () => {
      await reopen();
      answer = zitadelWith();
      expect(await invitation()).toMatchObject({ open: true, hasLogin: false });
      zitadelCalls.length = 0;
      await expect(joinWithLogin()).rejects.toMatchObject({ reason: 'passwordRequired' });
      expect(called()).toEqual(['ListUsers']);
      expect(internalAdapter.createUser).not.toHaveBeenCalled();
      expect(openMailbox).not.toHaveBeenCalled();
      const [invite] = (
        await pg.query<{ status: string }>("SELECT status FROM mail0_invitation WHERE id = 'inv'")
      ).rows;
      expect(invite?.status).toBe('pending');
    }));

  it('asks for a password when the login went between the page and Join', () =>
    noAccountOnEmail(async () => {
      await reopen();
      answer = zitadelWith(login('old-login'));
      expect(await invitation()).toMatchObject({ hasLogin: true });
      answer = zitadelWith();
      await expect(joinWithLogin()).rejects.toMatchObject({ reason: 'passwordRequired' });
      expect(called()).not.toContain('CreateUser');
      expect(openMailbox).not.toHaveBeenCalled();
    }));

  it("fails the page, and doesn't guess, when the login lookup fails", async () => {
    await reopen();
    answer = () => Response.json({ message: 'down' }, { status: 503 });
    await expect(invitation()).rejects.toThrow();
    await expect(joinWithLogin()).rejects.not.toMatchObject({ reason: 'passwordRequired' });
    expect(openMailbox).not.toHaveBeenCalled();
  });

  it("doesn't look up or show a login for a closed invite", async () => {
    await pg.exec("UPDATE mail0_invitation SET status = 'accepted' WHERE id = 'inv'");
    answer = zitadelWith(login('old-login'));
    expect(await invitation()).toMatchObject({ open: false, hasLogin: false });
    expect(zitadelCalls).toEqual([]);
  });

  it("doesn't blame the password for a refusal that isn't about it", () =>
    noAccountOnEmail(async () => {
      await reopen();
      answer = (url) =>
        url.endsWith('/CreateUser')
          ? Response.json({ code: 'failed_precondition', message: 'no' }, { status: 400 })
          : Response.json({});
      await expect(accept()).rejects.toThrow('returned 400: no');
    }));
});

describe('team.remove', () => {
  const asAnn = teamRouter.createCaller({
    sessionUser: { id: 'ann' },
    c: { var: { auth }, req: { raw: new Request('http://app.test') } },
  } as never);
  const remove = () => asAnn.remove({ organizationId: 'biz', memberId: 'm-bo' });
  const roleOfBo = async () =>
    (await pg.query<{ role: string }>("SELECT role FROM mail0_member WHERE id = 'm-bo'")).rows[0]
      ?.role;
  const isMember = async () =>
    (await pg.query("SELECT 1 FROM mail0_member WHERE id = 'm-bo'")).rows.length === 1;
  /** Bo as before any removal. */
  const reset = () =>
    pg.exec(`UPDATE mail0_connection SET user_id = 'bo' WHERE id = 'bo-box';
      DELETE FROM mail0_handover;
      INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
        VALUES ('m-bo', 'biz', 'bo', 'member', now()) ON CONFLICT DO NOTHING;`);
  const zitadelRoles = (url: string) =>
    Response.json(url.endsWith('/ListAuthorizations') ? { authorizations: [{ id: 'grant' }] } : {});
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
        VALUES ('bo-box', 'bo', 'bo@acme.test', 'cloudflare', '', now(), now(), now());
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ('acc-bo', 'z-bo', 'zitadel', 'bo', now(), now());`),
  );

  it("archives the member's chats under their own id before the mailbox moves to the admin", async () => {
    const seen: unknown[] = [];
    archive.mockImplementationOnce(async () => void seen.push(await holder(), await handovers()));
    await remove();
    expect(archive.mock.calls).toEqual([['bo-box', 'bo', 'removal-m-bo']]);
    expect(seen).toEqual(['bo', 0]);
    expect(await holder()).toBe('ann');
  });

  it('stops before the mailbox moves when the archive fails, so the removal can be retried', async () => {
    await reset();
    archive.mockRejectedValueOnce(new Error('r2 down'));
    await expect(remove()).rejects.toThrow('r2 down');
    expect(await holder()).toBe('bo');
    expect(await handovers()).toBe(0);
  });

  it("takes them out of the business and takes their Zitadel role, so a sign-in can't bring them back", async () => {
    await reset();
    answer = zitadelRoles;
    await remove();
    expect(await isMember()).toBe(false);
    expect(zitadelCalls.map((c) => [c.url.split('/').pop(), c.body])).toEqual([
      [
        'ListAuthorizations',
        {
          filters: [
            { inUserIds: { ids: ['z-bo'] } },
            { organizationId: { id: 'zorg' } },
            { projectId: { id: 'project' } },
          ],
        },
      ],
      ['DeleteAuthorization', { id: 'grant' }],
    ]);
    expect(internalAdapter.deleteUserSessions).toHaveBeenCalledWith('bo');
  });

  it('changes nothing when Zitadel fails, and works when tried again', async () => {
    await reset();
    answer = (url) =>
      url.endsWith('/DeleteAuthorization')
        ? Response.json({ message: 'down' }, { status: 503 })
        : zitadelRoles(url);
    await expect(remove()).rejects.toThrow('503');
    expect([await isMember(), await holder(), await handovers()]).toEqual([true, 'bo', 0]);
    // Nor when signing them out does.
    answer = zitadelRoles;
    internalAdapter.deleteUserSessions.mockRejectedValueOnce(new Error('sessions down'));
    await expect(remove()).rejects.toThrow('sessions down');
    expect([await isMember(), await holder()]).toEqual([true, 'bo']);
    await remove();
    expect([await isMember(), await holder()]).toEqual([false, 'ann']);
  });

  it("changes nothing where Zitadel doesn't show us the business, as its empty list looks like no role", async () => {
    await reset();
    answer = () => Response.json({});
    await expect(remove()).rejects.toThrow('does not manage organization zorg');
    expect([await isMember(), await holder()]).toEqual([true, 'bo']);
    await pg.exec("UPDATE mail0_member SET role = 'owner' WHERE user_id = 'ann'");
    await expect(
      asAnn.updateRole({ organizationId: 'biz', memberId: 'm-bo', role: 'admin' }),
    ).rejects.toThrow('does not manage organization zorg');
    expect(await roleOfBo()).toBe('member');
    await pg.exec("UPDATE mail0_member SET role = 'admin' WHERE user_id = 'ann'");
    // Seen, and without a role: nothing left to take, so a removal finishes.
    answer = managed;
    await remove();
    expect(await isMember()).toBe(false);
  });

  it('removes someone from a business that has no Zitadel organization', async () => {
    await reset();
    await pg.exec("DELETE FROM mail0_zitadel_organization WHERE organization_id = 'biz'");
    await remove();
    expect([await isMember(), zitadelCalls]).toEqual([false, []]);
    await pg.exec(
      "INSERT INTO mail0_zitadel_organization (zitadel_org_id, organization_id) VALUES ('zorg', 'biz')",
    );
  });

  it('closes every invite a removed person could come back by', async () => {
    await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('ned', 'Ned', 'ned@home.test', true, now(), now());
      INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
        VALUES ('m-ned', 'biz', 'ned', 'member', now());
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ('acc-ned', 'by-login', 'zitadel', 'ned', now(), now());
      INSERT INTO mail0_connection (id, user_id, email, provider_id, scope, expires_at, created_at, updated_at)
        VALUES ('ned-box', 'ned', 'Ned@acme.test', 'cloudflare', '', now(), now(), now());
      INSERT INTO mail0_invitation (id, organization_id, email, role, status, expires_at, inviter_id, send_to)
        VALUES ('by-address', 'biz', 'ned@acme.test', 'member', 'pending', now() + interval '1 day', 'ann', 'x@home.test'),
          ('by-login', 'biz', 'before@acme.test', 'member', 'accepted', now() + interval '1 day', 'ann', 'y@home.test'),
          ('by-email', 'biz', 'ned2@acme.test', 'member', 'pending', now() + interval '1 day', 'ann', 'Ned@home.test'),
          ('another', 'biz', 'zoe@acme.test', 'member', 'pending', now() + interval '1 day', 'ann', 'zoe@home.test');`);
    await asAnn.remove({ organizationId: 'biz', memberId: 'm-ned' });
    const { rows } = await pg.query<{ id: string; status: string }>(
      "SELECT id, status FROM mail0_invitation WHERE id LIKE 'by-%' OR id = 'another'",
    );
    expect(Object.fromEntries(rows.map((row) => [row.id, row.status]))).toEqual({
      'by-address': 'canceled',
      'by-login': 'canceled',
      'by-email': 'canceled',
      another: 'pending',
    });
  });

  it.each([
    [
      'invite',
      () =>
        asAnn.invite({
          organizationId: 'biz',
          localPart: 'x',
          domain: 'acme.test',
          name: 'X',
          sendTo: 'x@acme.test',
          role: 'member',
        }),
    ],
    ['release', () => asAnn.release({ organizationId: 'biz', connectionId: 'none' })],
    ['reactivateMailbox', () => asAnn.reactivateMailbox({ connectionId: 'none' })],
    ['accept', () => accept('A-password1!', 'none')],
  ])('%s decides on nothing Hyperdrive may have cached', async (_name, call) => {
    await expect(call()).rejects.toThrow();
    expect(queries.length).toBeGreaterThan(0);
    expect(cacheable).toEqual([]);
  });

  it('keeps someone made an admin, or given another mailbox, while they were being removed', async () => {
    await reset();
    archive.mockImplementationOnce(() =>
      pg.exec("UPDATE mail0_member SET role = 'admin' WHERE id = 'm-bo'"),
    );
    await expect(remove()).rejects.toMatchObject({ code: 'CONFLICT' });
    await pg.exec("UPDATE mail0_member SET role = 'member' WHERE id = 'm-bo'");
    archive.mockImplementationOnce(() =>
      pg.exec(`INSERT INTO mail0_connection (id, user_id, email, provider_id, scope, expires_at, created_at, updated_at)
        VALUES ('bo-new', 'bo', 'bo2@acme.test', 'cloudflare', '', now(), now(), now())`),
    );
    await expect(remove()).rejects.toMatchObject({ code: 'CONFLICT' });
    expect([await isMember(), await holder()]).toEqual([true, 'bo']);
    await pg.exec("DELETE FROM mail0_connection WHERE id = 'bo-new'");
  });

  it('changes a role here and in Zitadel, or neither, while a sign-in waits', async () => {
    await reset();
    await pg.exec("UPDATE mail0_member SET role = 'owner' WHERE user_id = 'ann'");
    const change = () =>
      asAnn.updateRole({ organizationId: 'biz', memberId: 'm-bo', role: 'admin' });
    answer = () => Response.json({ message: 'down' }, { status: 503 });
    await expect(change()).rejects.toThrow('503');
    expect(await roleOfBo()).toBe('member');
    answer = zitadelRoles;
    queries.length = 0;
    await change();
    expect(zitadelCalls.at(-1)).toMatchObject({
      url: expect.stringMatching(/UpdateAuthorization$/),
      body: { id: 'grant', roleKeys: ['admin'] },
    });
    expect(await roleOfBo()).toBe('admin');
    const locked = queries.findIndex((q) => /"mail0_organization".* for update/.test(q));
    const changed = queries.findIndex((q) => q.startsWith('update "mail0_member"'));
    expect(locked).toBeGreaterThan(-1);
    expect(locked).toBeLessThan(changed);
    await pg.exec(`UPDATE mail0_member SET role = 'member' WHERE user_id = 'bo';
      UPDATE mail0_member SET role = 'admin' WHERE user_id = 'ann'`);
  });

  it("clears the released account's archived chats", async () => {
    await reset();
    await remove();
    await asAnn.release({ organizationId: 'biz', connectionId: 'bo-box' });
    expect((await pg.query("SELECT 1 FROM mail0_user WHERE id = 'bo'")).rows).toEqual([]);
    expect(clearChatArchive).toHaveBeenCalledWith('bo');
  });
});

describe('deleting an account in a business', async () => {
  const { handOverMailboxes, leaveAndDelete, mailboxHeirs, mailboxesKeptByBusiness } = await import(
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

  it("sends under the holder's name while the mailbox has none of its own", async () => {
    const { namedMailbox } = await import('../../lib/mailbox-profile');
    expect(await namedMailbox(db, 'cy-box')).toMatchObject({ id: 'cy-box', name: 'Cy' });
    await pg.exec("UPDATE mail0_connection SET name = 'Cy at Acme' WHERE id = 'cy-box'");
    expect(await namedMailbox(db, 'cy-box')).toMatchObject({ name: 'Cy at Acme' });
    expect(await namedMailbox(db, 'none')).toBeUndefined();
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
    expect(photos.delete).toHaveBeenCalledWith(['cy-box/photo/1']);
    expect(readSenderName).toHaveBeenCalled();
    expect(forgetHolder).toHaveBeenCalled();
  });

  it('refuses while no one else could run the business', async () => {
    await pg.exec("UPDATE mail0_connection SET user_id = 'cy' WHERE id = 'cy-box'");
    await role('ann', 'member');
    await expect(mailboxHeirs(db, 'cy')).rejects.toMatchObject({ reason: 'businessNeedsAdmin' });
    // Nor may its owner leave only members behind, with no mailbox of its own to hand over.
    await pg.exec("UPDATE mail0_connection SET user_id = 'ann' WHERE id = 'cy-box'");
    await role('cy', 'owner');
    await expect(mailboxHeirs(db, 'cy')).rejects.toMatchObject({ reason: 'businessNeedsAdmin' });
    await role('cy', 'member');
    expect(await mailboxHeirs(db, 'cy')).toEqual([]);
    await pg.exec("UPDATE mail0_connection SET user_id = 'cy' WHERE id = 'cy-box'");
    await role('ann', 'admin');
  });

  const boxes = async () =>
    Object.fromEntries(
      (
        await pg.query<{ id: string; user_id: string }>('SELECT id, user_id FROM mail0_connection')
      ).rows.map((row) => [row.id, row.user_id]),
    );
  const box = (id: string, userId: string, email: string, provider = 'cloudflare') =>
    `INSERT INTO mail0_connection (id, user_id, email, provider_id, scope, expires_at, created_at, updated_at)
       VALUES ('${id}', '${userId}', '${email}', '${provider}', '', now(), now(), now());`;
  const person = (id: string, as: string) =>
    `INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
       VALUES ('${id}', '${id}', '${id}@home.test', true, now(), now());
     INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
       VALUES ('m-${id}', 'biz', '${id}', '${as}', now() + interval '1 hour');`;

  it('passes over an admin who already has the address, before any chat is archived', async () => {
    await pg.exec(box('ann-imap', 'ann', 'cy@acme.test', 'imap'));
    await expect(mailboxHeirs(db, 'cy')).rejects.toMatchObject({ reason: 'heirHasAddress' });
    const to = { organizationId: 'biz', userId: 'cy', handoverId: 'x' };
    await expect(handOverMailboxes(db, { ...to, adminId: 'ann' })).rejects.toMatchObject({
      reason: 'heirHasAddress',
    });
    expect(archive).not.toHaveBeenCalled();
    await pg.exec(person('dee', 'admin'));
    expect(await mailboxHeirs(db, 'cy')).toMatchObject([{ adminId: 'dee' }]);
    await pg.exec("DELETE FROM mail0_connection WHERE id = 'ann-imap'");
  });

  it('moves nothing to someone who stopped being an admin while the chats were archived', async () => {
    archive.mockImplementationOnce(() => role('dee', 'member'));
    const to = { organizationId: 'biz', userId: 'cy', handoverId: 'x' };
    expect(await handOverMailboxes(db, { ...to, adminId: 'dee' })).toBe(false);
    expect((await boxes())['cy-box']).toBe('cy');
  });

  it("gives no mailbox away when their role in the business couldn't be taken", async () => {
    await pg.exec(`${person('jo', 'member')} ${box('jo-box', 'jo', 'jo@acme.test')}
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ('acc-jo', 'z-jo', 'zitadel', 'jo', now(), now());`);
    // Zitadel doesn't show us the business, then refuses our token.
    for (const [response, error] of [
      [() => Response.json({}), 'does not manage organization zorg'],
      [() => Response.json({}, { status: 401 }), '401'],
    ] as const) {
      answer = response;
      await expect(leaveAndDelete('jo')).rejects.toThrow(error);
      expect((await boxes())['jo-box']).toBe('jo');
      expect(archive).not.toHaveBeenCalled();
    }
    answer = managed;
    await leaveAndDelete('jo');
    expect((await boxes())['jo-box']).toBe('ann');
  });

  it('keeps a mailbox handed to the leaver while they were being deleted', async () => {
    await role('cy', 'admin');
    await pg.exec(person('eve', 'member') + box('eve-box', 'eve', 'eve@acme.test'));
    // Once cy's own mailboxes are listed and queued for the wipe, eve leaves and cy gets hers.
    const handed = vi.fn();
    scheduleWipe.mockImplementationOnce(async () => {
      const from = { organizationId: 'biz', userId: 'eve', adminId: 'cy', handoverId: 'y' };
      handed(await handOverMailboxes(db, from));
    });
    const gone = await leaveAndDelete('cy');
    expect(handed).toHaveBeenCalledWith(true);
    expect(gone.map((mailbox) => mailbox.id)).toEqual(['cy-own']);
    expect(await boxes()).toMatchObject({ 'cy-box': 'ann', 'eve-box': 'ann' });
    expect((await pg.query("SELECT 1 FROM mail0_user WHERE id = 'cy'")).rows).toEqual([]);
  });

  it('deletes the last person of a business without billing, asking it nothing', async () => {
    // This env has no BILLING binding: a billing call would throw and refuse the delete.
    await pg.exec(`INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('alone', 'Alone', 'alone', now());
      INSERT INTO mail0_zitadel_organization (zitadel_org_id, organization_id) VALUES ('zalone', 'alone');
      INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('kai', 'Kai', 'kai@home.test', true, now(), now());
      INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
        VALUES ('m-kai', 'alone', 'kai', 'owner', now());`);
    await leaveAndDelete('kai');
    expect((await pg.query("SELECT 1 FROM mail0_user WHERE id = 'kai'")).rows).toEqual([]);
  });

  it("releases a business's domains with its last person, and not before", async () => {
    const setups = async () =>
      (
        await pg.query<{ domain: string; user_id: string | null }>(
          'SELECT domain, user_id FROM mail0_cloudflare_mail_domain ORDER BY domain',
        )
      ).rows.map((row) => [row.domain, row.user_id]);
    const domains = async () =>
      (
        await pg.query<{ domain: string }>(
          "SELECT domain FROM mail0_organization_domain WHERE organization_id = 'solo'",
        )
      ).rows.map((row) => row.domain);
    await pg.exec(`INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('solo', 'Solo', 'solo', now());
      INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('solo.test', 'solo', 'cloudflare');
      INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('fay', 'Fay', 'fay@home.test', true, now(), now()), ('gus', 'Gus', 'gus@home.test', true, now(), now());
      INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
        VALUES ('m-fay', 'solo', 'fay', 'owner', now()), ('m-gus', 'solo', 'gus', 'member', now());
      INSERT INTO mail0_zitadel_organization (zitadel_org_id, organization_id) VALUES ('zsolo', 'solo');
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ('acc-fay', 'z-fay', 'zitadel', 'fay', now(), now()), ('acc-gus', 'z-gus', 'zitadel', 'gus', now(), now());
      INSERT INTO mail0_session (id, token, user_id, expires_at, created_at, updated_at) VALUES ('s', 't', 'fay', now(), now(), now());
      ${box('fay-box', 'fay', 'fay@solo.test')}
      INSERT INTO mail0_cloudflare_mail_domain (domain, user_id, state, created_at, updated_at)
        VALUES ('solo.test', 'gus', 'live', now(), now()), ('gus.test', 'gus', 'pending', now(), now());
      INSERT INTO mail0_hosted_address (address, connection_id, created_at, deleted_at)
        VALUES ('sales@solo.test', 'fay-box', now(), null), ('old@solo.test', null, now(), now()), ('x@sub.solo.test', null, now(), now());`);
    const extras = async () =>
      (
        await pg.query<{ address: string }>(
          'SELECT address FROM mail0_hosted_address ORDER BY address',
        )
      ).rows.map((row) => row.address);
    // Their archive goes only once the account is gone, and a failure there doesn't undo that.
    clearChatArchive.mockImplementationOnce(async () => {
      expect((await pg.query("SELECT 1 FROM mail0_user WHERE id = 'gus'")).rows).toEqual([]);
      throw new Error('r2 down');
    });
    // Fay is still here, so Gus's role goes, or a sign-in would let him in again; a failure keeps him.
    const holding: typeof answer = (url, body) =>
      url.endsWith('/ListAuthorizations')
        ? Response.json({ authorizations: [{ id: 'grant' }] })
        : managed(url, body);
    answer = (url, body) =>
      url.endsWith('/DeleteAuthorization')
        ? Response.json({}, { status: 503 })
        : holding(url, body);
    await expect(leaveAndDelete('gus')).rejects.toThrow('503');
    expect((await pg.query("SELECT 1 FROM mail0_user WHERE id = 'gus'")).rows).toHaveLength(1);
    answer = holding;
    await leaveAndDelete('gus');
    expect(zitadelCalls.at(-1)).toMatchObject({
      url: expect.stringMatching(/DeleteAuthorization$/),
      body: { id: 'grant' },
    });
    expect(clearChatArchive).toHaveBeenCalledWith('gus');
    expect(await domains()).toEqual(['solo.test']);
    expect(await extras()).toEqual(['old@solo.test', 'sales@solo.test', 'x@sub.solo.test']);
    // Gus connected it: the business's domain keeps its setup, and his own claim goes with him.
    expect(await setups()).toEqual([['solo.test', null]]);
    // A business mailbox still in someone else's hands: someone is still here.
    await pg.exec(
      `${person('hal', 'member')} ${box('hal-box', 'hal', 'old@held.test')}
       INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
         VALUES ('ivy', 'Ivy', 'ivy@home.test', true, now(), now());
       INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('held', 'Held', 'held', now());
       INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('held.test', 'held', 'cloudflare');
       INSERT INTO mail0_member (id, organization_id, user_id, role, created_at) VALUES ('m-ivy', 'held', 'ivy', 'owner', now())`,
    );
    await leaveAndDelete('ivy');
    expect(
      (await pg.query("SELECT 1 FROM mail0_organization_domain WHERE domain = 'held.test'")).rows,
    ).toHaveLength(1);
    // The last one out keeps theirs: no one else could let anyone in again.
    zitadelCalls.length = 0;
    await leaveAndDelete('fay');
    expect(zitadelCalls).toEqual([]);
    expect(await setups()).toEqual([]);
    // Whoever proves the domain next can have any address on it.
    expect(await extras()).toEqual(['x@sub.solo.test']);
    expect(await domains()).toEqual([]);
    expect((await boxes())['fay-box']).toBeUndefined();
    expect((await pg.query('SELECT 1 FROM mail0_session')).rows).toEqual([]);
    expect(
      (await pg.query("SELECT 1 FROM mail0_organization WHERE id = 'solo'")).rows,
    ).toHaveLength(1);
  });

  it('makes whoever takes over an owner who leaves the owner, in Zitadel too, or deletes nothing', async () => {
    // Olo owns three businesses: one with a mailbox of theirs to hand over, one without, and one
    // with another owner, Sam, who can't take Olo's mailbox there, as he has its address.
    await pg.exec(`INSERT INTO mail0_organization (id, name, slug, created_at)
        VALUES ('own', 'Own', 'own', now()), ('own2', 'Own2', 'own2', now()), ('own3', 'Own3', 'own3', now());
      INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider)
        VALUES ('own.test', 'own', 'cloudflare'), ('own3.test', 'own3', 'cloudflare');
      INSERT INTO mail0_zitadel_organization (zitadel_org_id, organization_id)
        VALUES ('zown', 'own'), ('zown2', 'own2'), ('zown3', 'own3');
      INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('olo', 'Olo', 'olo@home.test', true, now(), now()),
          ('pat', 'Pat', 'pat@home.test', true, now(), now()),
          ('rae', 'Rae', 'rae@home.test', true, now(), now()),
          ('sam', 'Sam', 'sam@home.test', true, now(), now()),
          ('tia', 'Tia', 'tia@home.test', true, now(), now());
      INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
        VALUES ('m-olo', 'own', 'olo', 'owner', now()), ('m-pat', 'own', 'pat', 'admin', now()),
          ('m-olo2', 'own2', 'olo', 'owner', now()), ('m-rae', 'own2', 'rae', 'admin', now()),
          ('m-olo3', 'own3', 'olo', 'owner', now()), ('m-sam', 'own3', 'sam', 'owner', now()),
          ('m-tia', 'own3', 'tia', 'admin', now());
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ('acc-olo', 'z-olo', 'zitadel', 'olo', now(), now()),
          ('acc-pat', 'z-pat', 'zitadel', 'pat', now(), now()),
          ('acc-rae', 'z-rae', 'zitadel', 'rae', now(), now()),
          ('acc-sam', 'z-sam', 'zitadel', 'sam', now(), now()),
          ('acc-tia', 'z-tia', 'zitadel', 'tia', now(), now());
      ${box('olo-box', 'olo', 'olo@own.test')} ${box('olo-box3', 'olo', 'olo@own3.test')}
      ${box('sam-imap', 'sam', 'olo@own3.test', 'imap')}`);
    const roles = async () =>
      (
        await pg.query<{ organization_id: string; user_id: string; role: string }>(
          "SELECT organization_id, user_id, role FROM mail0_member WHERE organization_id LIKE 'own%' ORDER BY organization_id, user_id",
        )
      ).rows.map((row) => [row.organization_id, row.user_id, row.role]);
    // Each login holds one grant, named after it.
    const granted: typeof answer = (url, body) =>
      url.endsWith('/ListAuthorizations')
        ? Response.json({
            authorizations: [
              {
                id: `g-${(body as { filters: [{ inUserIds: { ids: [string] } }] }).filters[0].inUserIds.ids[0]}`,
              },
            ],
          })
        : managed(url, body);
    answer = (url, body) =>
      url.endsWith('/UpdateAuthorization')
        ? Response.json({}, { status: 503 })
        : granted(url, body);
    await expect(leaveAndDelete('olo')).rejects.toThrow('503');
    expect(await roles()).toEqual([
      ['own', 'olo', 'owner'],
      ['own', 'pat', 'admin'],
      ['own2', 'olo', 'owner'],
      ['own2', 'rae', 'admin'],
      ['own3', 'olo', 'owner'],
      ['own3', 'sam', 'owner'],
      ['own3', 'tia', 'admin'],
    ]);
    // The mailboxes moved first; the account and its roles stay until a retry finishes.
    expect(await boxes()).toMatchObject({ 'olo-box': 'pat', 'olo-box3': 'tia' });
    expect((await pg.query("SELECT 1 FROM mail0_user WHERE id = 'olo'")).rows).toHaveLength(1);
    answer = granted;
    zitadelCalls.length = 0;
    await leaveAndDelete('olo');
    // Where Sam still owns it, Tia takes the mailbox and stays an admin.
    expect(await roles()).toEqual([
      ['own', 'pat', 'owner'],
      ['own2', 'rae', 'owner'],
      ['own3', 'sam', 'owner'],
      ['own3', 'tia', 'admin'],
    ]);
    expect(await boxes()).toMatchObject({ 'olo-box': 'pat', 'olo-box3': 'tia' });
    const changes = zitadelCalls
      .filter((c) => /(Update|Delete)Authorization$/.test(c.url))
      .map((c) => c.body as { id: string; roleKeys?: string[] });
    // The new owners' roles come before the old one's go.
    expect(changes.slice(0, 2)).toEqual(
      expect.arrayContaining([
        { id: 'g-z-pat', roleKeys: ['owner'] },
        { id: 'g-z-rae', roleKeys: ['owner'] },
      ]),
    );
    expect(changes.slice(2)).toEqual([{ id: 'g-z-olo' }, { id: 'g-z-olo' }, { id: 'g-z-olo' }]);
  });

  it("gives a returning member's mailboxes to the owner, not to whoever took their old ones", async () => {
    await pg.exec(`INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('back', 'Back', 'back', now());
      INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('back.test', 'back', 'cloudflare');
      INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('wen', 'Wen', 'wen@home.test', true, now(), now()),
          ('xan', 'Xan', 'xan@home.test', true, now(), now()),
          ('vic', 'Vic', 'vic@home.test', true, now(), now());
      INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
        VALUES ('m-wen', 'back', 'wen', 'owner', now()), ('m-xan', 'back', 'xan', 'admin', now()),
          ('m-vic', 'back', 'vic', 'member', now());
      ${box('xan-old', 'xan', 'old@back.test')} ${box('vic-box', 'vic', 'vic@back.test')}
      INSERT INTO mail0_handover (connection_id, organization_id, removed_user_id)
        VALUES ('xan-old', 'back', 'vic');`);
    // Xan took Vic's old mailbox when Vic was removed once; Vic came back by a new invite.
    expect(await mailboxHeirs(db, 'vic')).toMatchObject([
      { organizationId: 'back', adminId: 'wen' },
    ]);
  });

  it('keeps an invite open when whoever sent it deletes their account, naming the business', async () => {
    await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('uma', 'Uma', 'uma@home.test', true, now(), now());
      INSERT INTO mail0_invitation (id, organization_id, email, role, status, expires_at, inviter_id, send_to)
        VALUES ('inv-uma', 'biz', 'kim@acme.test', 'member', 'pending', now() + interval '1 day', 'uma', 'kim@home.test');
      DELETE FROM mail0_user WHERE id = 'uma';`);
    expect(await caller().invitation({ id: 'inv-uma' })).toMatchObject({
      address: 'kim@acme.test',
      inviter: 'acme.test',
      open: true,
    });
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

  it('leaves a photo the new holder is putting there, before their mailbox names it', async () => {
    await hold('ann');
    photos.list.mockImplementationOnce(async ({ prefix }) => ({
      objects: [
        { key: `${prefix}1`, customMetadata: { userId: 'ann' } },
        { key: `${prefix}new`, customMetadata: { userId: 'made2' } },
      ],
    }));
    await accept('A-password1!', 'inv2');
    expect(photos.list).toHaveBeenLastCalledWith({
      prefix: 'old-box/photo/',
      include: ['customMetadata'],
    });
    expect(photos.delete).toHaveBeenCalledWith(['old-box/photo/1']);
  });

  it("archives the admin's chats under the admin's id before the mailbox moves to the new member", async () => {
    await hold('ann');
    const seen: unknown[] = [];
    archive.mockImplementationOnce(async () => void seen.push(await holder()));
    await accept('A-password1!', 'inv2');
    expect(archive.mock.calls).toEqual([['old-box', 'ann', 'takeover-inv2']]);
    expect(seen).toEqual(['ann']);
    expect(await holder()).toBe('made2');
    // The business first, as every other move: PGlite can't show two of them waiting.
    const locked = queries.findIndex((q) => /"mail0_organization".* for update/.test(q));
    const claimed = queries.findIndex((q) => q.startsWith('delete from "mail0_handover"'));
    expect(locked).toBeGreaterThan(-1);
    expect(locked).toBeLessThan(claimed);
    expect(photos.delete).toHaveBeenCalledWith(['old-box/photo/1']);
    expect(readSenderName).toHaveBeenCalled();
    expect(forgetHolder).toHaveBeenCalled();
  });

  it('moves nothing when the mailbox changed hands while its chats were archived', async () => {
    await hold('ann');
    archive.mockImplementationOnce(() => hold('dee'));
    await expect(accept('A-password1!', 'inv2')).rejects.toThrow('changed hands');
    expect(await holder()).toBe('dee');
    expect(
      (await pg.query("SELECT 1 FROM mail0_handover WHERE connection_id = 'old-box'")).rows,
    ).toHaveLength(1);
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

describe('signing in to a business', async () => {
  const { signInBusiness } = await import('../../lib/zitadel');
  const segment = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const token = (org: string, role: string) =>
    `${segment({ alg: 'none' })}.${segment({
      sub: 'z-ola',
      email: 'ola@home.test',
      email_verified: true,
      'urn:zitadel:iam:user:resourceowner:id': org,
      'urn:zitadel:iam:org:project:roles': { [role]: { [org]: 'd' } },
    })}.`;
  /** Signs Ola in with a token from before whatever Zitadel answers now. */
  const signIn = async (role = 'admin', org = 'zorg') => {
    await pg.query("UPDATE mail0_account SET id_token = $1 WHERE id = 'acc-ola'", [
      token(org, role),
    ]);
    return signInBusiness(db, 'ola', 'Mail');
  };
  const holds = (...keys: string[]) => {
    answer = (url, body) =>
      url.endsWith('/ListAuthorizations')
        ? Response.json({
            authorizations: keys.length ? [{ id: 'g', roles: keys.map((key) => ({ key })) }] : [],
          })
        : managed(url, body);
  };
  const role = async () =>
    (await pg.query<{ role: string }>("SELECT role FROM mail0_member WHERE user_id = 'ola'"))
      .rows[0]?.role;

  beforeAll(() =>
    pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
        VALUES ('ola', 'Ola', 'ola@home.test', true, now(), now());
      INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at)
        VALUES ('acc-ola', 'z-ola', 'zitadel', 'ola', now(), now());`),
  );

  it('refuses someone whose role was taken after their token was made', async () => {
    holds();
    await expect(signIn()).rejects.toMatchObject({ body: { code: 'zitadel_no_role' } });
    expect(await role()).toBeUndefined();
  });

  it('gives the role held now, not the one in the token, read once a removal is through', async () => {
    holds('member');
    expect(await signIn('admin')).toBe('biz');
    expect(await role()).toBe('member');
    const locked = queries.findIndex((q) => /"mail0_organization".* for update/.test(q));
    const joined = queries.findIndex((q) => q.startsWith('insert into "mail0_member"'));
    expect(locked).toBeGreaterThan(-1);
    expect(locked).toBeLessThan(joined);
    // The token and the business it names, past Hyperdrive's cache.
    for (const table of ['mail0_account', 'mail0_zitadel_organization'])
      expect(queries.find((q) => q.includes(`from "${table}"`))).toContain('now()');
  });

  it("takes the token's role, and logs it, where Zitadel doesn't show us the business", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = () => Response.json({});
    await signIn('admin');
    expect(await role()).toBe('admin');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('role taken from the token'));
    warn.mockRestore();
  });

  it('refuses with its own code, and changes no role, when Zitadel refuses our token', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const before = await role();
    answer = () => Response.json({ code: 'unauthenticated' }, { status: 401 });
    await expect(signIn('owner')).rejects.toMatchObject({
      body: { code: 'role_check_unavailable' },
    });
    expect(await role()).toBe(before);
    expect(logged).toHaveBeenCalledWith(
      expect.stringContaining('sign-in refused'),
      expect.objectContaining({ message: expect.stringContaining('401') }),
    );
    logged.mockRestore();
  });

  it('makes a new business for its owner without asking Zitadel again', async () => {
    holds();
    expect(await signIn('owner', 'znew')).not.toBe('biz');
    expect(zitadelCalls).toEqual([]);
  });
});
