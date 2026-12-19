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
vi.mock('../../lib/mail-providers', () => ({ findMailProvider: () => ({ openMailbox }) }));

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
const accept = (password = 'A-password1!') =>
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
    .accept({ id: 'inv', name: 'New Person', password });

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
    answer = () => Response.json({ code: 'invalid_argument', message: 'Password must contain a symbol' }, { status: 400 });
    await expect(accept('weak')).rejects.toMatchObject({ reason: 'passwordRejected', detail: 'Password must contain a symbol' });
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
      human: { email: { email: 'new@home.test', isVerified: true }, profile: { givenName: 'New', familyName: 'Person' } },
    });
    expect(zitadelCalls[1]?.body).toEqual({ userId: 'inv', projectId: 'project', organizationId: 'zorg', roleKeys: ['admin'] });
    expect(internalAdapter.linkAccount).toHaveBeenCalledWith({ userId: 'made', providerId: 'zitadel', accountId: 'inv' });
    expect(openMailbox).toHaveBeenCalledWith(expect.objectContaining({ userId: 'made', address: 'new@acme.test' }));
    const [invite] = (await pg.query<{ status: string }>("SELECT status FROM mail0_invitation WHERE id = 'inv'")).rows;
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
