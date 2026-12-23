import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import { UnsecuredJWT } from 'jose';
import type { DB } from '../../db';
import { join } from 'node:path';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;

/** billing-management with one company: the plans it holds, and whether it answers. */
const company = vi.hoisted(() => ({
  plans: [] as { id: string; status: string; priced: boolean; canceledAt?: number | null }[],
  down: false,
  cancelDown: false,
  unlinked: false,
  /** Another refusal than `org not linked`, by status. */
  refuses: 0,
  asked: 0,
}));
const { env, sent } = vi.hoisted(() => ({
  sent: [] as { to: string[]; text: string }[],
  env: {
    BETTER_AUTH_SECRET: 'test-secret',
    AIINBX_API_KEY: 'key',
    AIINBX_LINK_APPS: 'google:app_1',
    VITE_PUBLIC_APP_URL: 'https://app.test',
    RESEND_API_KEY: 'resend' as string | undefined,
    BILLING_PROVIDER: 'billing-management',
    BILLING_API_KEY: 'k',
    BILLING: {
      fetch: async (url: URL, init?: RequestInit) => {
        company.asked++;
        const canceling = url.pathname === '/v1/cancel';
        if (company.down || (canceling && company.cancelDown))
          return Response.json({ error: 'down' }, { status: 503 });
        if (company.refuses)
          return Response.json({ error: 'refused' }, { status: company.refuses });
        if (company.unlinked) return Response.json({ error: 'org not linked' }, { status: 403 });
        if (url.pathname === '/v1/checkout') return Response.json({ url: 'https://pay.test' });
        if (!canceling)
          return Response.json({ plans: company.plans, balances: {}, hasPaymentMethod: true });
        const { plan } = JSON.parse(String(init?.body));
        for (const held of company.plans) if (held.id === plan) held.canceledAt = 1;
        return Response.json({ canceled: true });
      },
    },
  },
}));
const unlink = vi.hoisted(() => vi.fn(async (_key: string, _id: string) => undefined));
let mailError: { message: string } | null = null;

vi.mock('../../env', () => ({ env }));
vi.mock('../driver/aiinbx', () => ({
  aiInbxAccountName: async () => 'Ann',
  aiInbxLinkUrl: async (_key: string, link: { metadata: { claims: string } }) =>
    link.metadata.claims,
  aiInbxSpace: async () => 'spc',
  aiInbxUnlink: unlink,
}));
vi.mock('../services', () => ({
  redis: () => ({}),
  resend: () => ({
    emails: {
      send: async (mail: (typeof sent)[number]) => {
        if (!mailError) sent.push(mail);
        return { error: mailError };
      },
    },
  }),
}));
// Its calls are team-accept.test.ts's.
vi.mock('../zitadel', async (actual) => ({
  ...(await actual<typeof import('../zitadel')>()),
  assertRoleVisible: async () => undefined,
  setRole: async () => undefined,
  zitadelConfig: () => ({}),
}));
vi.mock('../server-utils', () => ({
  getZeroAgent: async () => ({ scheduleWipe: async () => undefined }),
  getZeroDB: vi.fn(),
  withDb: <T>(run: (db: DB) => Promise<T>) => run(db),
  withFreshDb: <T>(run: (db: DB) => Promise<T>) => run(db),
}));
vi.mock('../chat-attachments', async (actual) => ({
  ...(await actual<typeof import('../chat-attachments')>()),
  clearChatArchive: vi.fn(async () => undefined),
}));

const { linkEvent, memberLeft, startLink } = await import('../mail-providers/aiinbx-links');
const { settleAddOns, tellUnusedAddOns, linkingAddOns } = await import('./add-ons');
const { userRouter } = await import('../../trpc/routes/user');
const { billingRouter } = await import('../../trpc/routes/billing');
const { aiInbxLinkedRouter } = await import('../../trpc/routes/aiinbx-linked');
const { removeMailboxesAndPlans } = await import('../remove-mailbox-plans');
const { leaveAndDelete } = await import('../teams/leave');
const { linkedCover } = await import('.');
const { personOf } = await import('../zitadel');

const ADD_ON = 'mail-linked-account';
const held = (id: string, canceledAt: number | null = null) => ({
  id,
  status: 'active',
  priced: true,
  canceledAt,
});
const canceled = (id = ADD_ON) => company.plans.find((plan) => plan.id === id)?.canceledAt === 1;
/** The add-ons that wait to stop. */
const marks = async () =>
  (
    await pg.query<{ notified_at: unknown }>(
      'SELECT * FROM mail0_add_on_state WHERE unused_at IS NOT NULL',
    )
  ).rows;
const wait = (hours: number) =>
  pg.exec(`UPDATE mail0_add_on_state SET unused_at = unused_at - interval '${hours} hours',
    linking_until = linking_until - interval '${hours} hours'`);
/** Someone starts linking an account. */
const start = () => linkingAddOns(db, { payerId: 'biz', providerId: 'aiinbxLinked', hours: 48 });
const link = (id: string, user: string, linkedId: string | null = `mbx_${id}`) =>
  pg.exec(`INSERT INTO mail0_connection (id, user_id, email, provider_id, scope, expires_at, created_at, updated_at)
      VALUES ('${id}', '${user}', '${id}@gmail.test', 'aiinbxLinked', '', now(), now(), now());
    INSERT INTO mail0_hosted_mailbox (address, domain, connection_id, payer_id, linked_id, linked_account, created_at, updated_at)
      VALUES ('${id}@gmail.test', 'gmail.test', '${id}', 'biz', ${linkedId ? `'${linkedId}'` : 'NULL'}, 'google', now(), now())`);
const remove = (id: string) =>
  removeMailboxesAndPlans([id], () => pg.query('DELETE FROM mail0_connection WHERE id = $1', [id]));
const signIn = (user: string, role: string, expires = '1h') => {
  const token = new UnsecuredJWT({
    sub: user,
    email: `${user}@acme.test`,
    email_verified: true,
    'urn:zitadel:iam:user:resourceowner:id': 'zorg',
    'urn:zitadel:iam:org:project:roles': { [role]: { zorg: 'acme.test' } },
  })
    .setExpirationTime(expires)
    .encode();
  return pg.query(`UPDATE mail0_account SET id_token = $1 WHERE user_id = $2`, [token, user]);
};
const owner = async () => (await personOf(db, 'ann'))!;
/** AI Inbx reports that `user` signed in to `id`'s account again. */
const signedIn = async (id: string, user: string) =>
  linkEvent(
    'key',
    {
      type: 'mailbox.connected',
      data: {
        mailbox_id: `new_${id}`,
        address: `${id}@gmail.test`,
        provider: 'google',
        metadata: {
          claims: await startLink('key', {
            userId: user,
            payerId: 'biz',
            account: 'google',
            appId: 'app',
          }),
        },
      },
    },
    vi.fn(),
  );

const migrations = join(__dirname, '../../db/migrations');
beforeAll(async () => {
  for (const file of readdirSync(migrations)
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await pg.exec(readFileSync(join(migrations, file), 'utf8'));
});
beforeEach(async () => {
  Object.assign(company, {
    plans: [held(ADD_ON)],
    down: false,
    cancelDown: false,
    unlinked: false,
    refuses: 0,
    asked: 0,
  });
  env.AIINBX_LINK_APPS = 'google:app_1';
  sent.length = 0;
  mailError = null;
  env.RESEND_API_KEY = 'resend';
  unlink.mockClear();
  await pg.exec(`TRUNCATE mail0_user, mail0_organization CASCADE;
    INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at) VALUES
      ('ann', 'Ann', 'ann@acme.test', true, now(), now()), ('bo', 'Bo', 'bo@acme.test', true, now(), now());
    INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('biz', 'Acme', 'acme', now());
    INSERT INTO mail0_zitadel_organization (zitadel_org_id, organization_id) VALUES ('zorg', 'biz');
    INSERT INTO mail0_member (id, organization_id, user_id, role, created_at) VALUES
      ('m1', 'biz', 'ann', 'owner', now()), ('m2', 'biz', 'bo', 'member', now());
    INSERT INTO mail0_account (id, account_id, provider_id, user_id, created_at, updated_at) VALUES
      ('a1', 'ann', 'zitadel', 'ann', now(), now()), ('a2', 'bo', 'zitadel', 'bo', now(), now());`);
  await signIn('ann', 'owner');
  await signIn('bo', 'member');
});
afterAll(() => pg.close());

describe('removing linked accounts', () => {
  it('cancels the add-on with the last account only, after its row is gone', async () => {
    await link('one', 'ann');
    await link('two', 'ann');
    expect(await remove('one')).toEqual({ renews: false });
    expect(canceled()).toBe(false);
    expect(await marks()).toEqual([]);
    expect(await remove('two')).toEqual({ renews: false });
    expect(canceled()).toBe(true);
    expect(await marks()).toEqual([]);
  });

  it('cancels when the last two go at once', async () => {
    await link('one', 'ann');
    await link('two', 'ann');
    await Promise.all([remove('one'), remove('two')]);
    expect(canceled()).toBe(true);
    expect(await marks()).toEqual([]);
  });

  it('keeps the cancel of two at once that billing refuses', async () => {
    await link('one', 'ann');
    await link('two', 'ann');
    company.cancelDown = true;
    await Promise.all([remove('one'), remove('two')]);
    expect(await marks()).toHaveLength(1);
  });

  it('waits while another account is being linked, but not forever', async () => {
    await link('one', 'ann');
    await start();
    expect(await remove('one')).toEqual({ renews: true });
    await settleAddOns(db, await owner());
    await tellUnusedAddOns(db);
    expect(canceled()).toBe(false);
    expect(sent).toEqual([]);
    for (let day = 0; day < 6; day++) {
      await wait(24);
      await start();
      await settleAddOns(db, await owner());
    }
    expect(canceled()).toBe(false);
    await wait(25);
    await start();
    await settleAddOns(db, await owner());
    expect(canceled()).toBe(true);
  });

  it('waits for nobody signing in again to the account that goes', async () => {
    await link('one', 'ann');
    await aiInbxLinkedRouter
      .createCaller({ sessionUser: { id: 'ann' } } as never)
      .start({ account: 'google', connectionId: 'one' });
    expect(await remove('one')).toEqual({ renews: false });
    expect(canceled()).toBe(true);
  });

  it('never reads a refusal by billing as nothing to cancel', async () => {
    await link('one', 'ann');
    company.refuses = 403;
    expect(await remove('one')).toEqual({ renews: true });
    await settleAddOns(db, await owner()).catch(() => undefined);
    expect(await marks()).toHaveLength(1);
  });

  it('keeps an account whose link ended: its person can sign in again', async () => {
    await link('one', 'ann');
    await link('two', 'bo', null);
    await remove('one');
    expect(canceled()).toBe(false);
    // Nothing is linked, so its owner is told.
    expect(await marks()).toHaveLength(1);
  });

  it('tells the owners once only accounts whose link ended are left', async () => {
    await link('one', 'ann');
    await link('two', 'bo', null);
    // The daily job runs between the note and the delete, and finds the account still linked.
    await removeMailboxesAndPlans(['one'], async () => {
      await tellUnusedAddOns(db);
      expect(await marks()).toEqual([]);
      await pg.query("DELETE FROM mail0_connection WHERE id = 'one'");
    });
    expect(canceled()).toBe(false);
    expect(await marks()).toHaveLength(1);
  });

  it('cancels nothing for a delete that was refused, and forgets it', async () => {
    await link('one', 'ann');
    await removeMailboxesAndPlans(['one'], async () => false);
    await wait(100);
    await settleAddOns(db, await owner());
    await tellUnusedAddOns(db);
    expect(canceled()).toBe(false);
    expect(sent).toEqual([]);
    expect(await marks()).toEqual([]);
  });

  it('takes a cancel whose answer was lost as done', async () => {
    await link('one', 'ann');
    company.cancelDown = true;
    const { fetch } = env.BILLING;
    env.BILLING.fetch = async (url, init) => {
      if (url.pathname === '/v1/cancel') company.plans = [held(ADD_ON, 1)];
      return fetch(url, init);
    };
    expect(await remove('one').finally(() => (env.BILLING.fetch = fetch))).toEqual({
      renews: false,
    });
    expect(await marks()).toEqual([]);
  });
});

describe('a cancel that has to wait', () => {
  it('is made when the owner opens the app', async () => {
    await link('one', 'bo');
    expect(await memberLeft({ userId: 'bo', organizationId: 'biz', removedBy: 'bo' })).toBe(false);
    expect(await marks()).toHaveLength(1);
    const open = async (userId: string) => {
      const later: Promise<unknown>[] = [];
      await billingRouter
        .createCaller({
          sessionUser: { id: userId },
          c: { executionCtx: { waitUntil: (work: Promise<unknown>) => later.push(work) } },
        } as never)
        .settle();
      await Promise.all(later);
    };
    // Not by a member; nor does billing being down fail the call.
    await open('bo');
    company.down = true;
    await open('ann');
    company.down = false;
    expect(canceled()).toBe(false);
    await open('ann');
    expect(canceled()).toBe(true);
    expect(await marks()).toEqual([]);
  });

  it('survives a late sign-in by someone who left the business', async () => {
    await link('one', 'bo');
    await pg.exec("DELETE FROM mail0_member WHERE user_id = 'bo'");
    await memberLeft({ userId: 'bo', organizationId: 'biz', removedBy: 'bo' });
    await signedIn('one', 'bo');
    expect(unlink).toHaveBeenLastCalledWith('key', 'new_one');
    expect((await pg.query('SELECT payer_id, linked_id FROM mail0_hosted_mailbox')).rows).toEqual([
      { payer_id: null, linked_id: null },
    ]);
    expect(await marks()).toHaveLength(1);
  });

  it('tells the owners once, trying again until the email is sent', async () => {
    await link('one', 'bo');
    expect(await remove('one')).toEqual({ renews: true });
    mailError = { message: 'refused' };
    await tellUnusedAddOns(db);
    env.RESEND_API_KEY = undefined;
    mailError = null;
    await tellUnusedAddOns(db);
    expect(await marks()).toMatchObject([{ notified_at: null }]);
    env.RESEND_API_KEY = 'resend';
    await tellUnusedAddOns(db);
    await tellUnusedAddOns(db);
    expect(sent).toMatchObject([
      { to: ['ann@acme.test'], text: expect.stringContaining('we cancel it for you') },
    ]);
  });

  it('is told, but not canceled, when a link ends by itself', async () => {
    await link('one', 'bo');
    await link('two', 'ann');
    await link('three', 'ann');
    for (const id of ['one', 'two', 'three'])
      await linkEvent(
        'key',
        { type: 'mailbox.disconnected', data: { mailbox_id: `mbx_${id}` } },
        vi.fn(),
      );
    await pg.exec(`TRUNCATE mail0_send_usage;
      INSERT INTO mail0_send_usage VALUES ('received:three', to_char(now(), 'YYYY-MM-DD'), 99999)`);
    company.plans[0]!.canceledAt = undefined;
    await tellUnusedAddOns(db);
    // Each account with what can be done about it, and by whom.
    const [mail] = sent;
    expect(mail?.text).toMatch(/one@gmail.test is disconnected. bo@acme.test can sign in/);
    expect(mail?.text).toMatch(/two@gmail.test is disconnected. ann@acme.test can sign in/);
    expect(mail?.text).toMatch(
      /three@gmail.test is disconnected. .* ann@acme.test can .* next month/,
    );
    expect(mail?.text).toMatch(/may still renew, but none is connected/);
    expect(mail?.text).toMatch(/choose Billing/);
    await settleAddOns(db, await owner());
    expect(canceled()).toBe(false);
    // Signing in again ends the matter, so another disconnect is told again.
    await signedIn('one', 'bo');
    expect(await marks()).toEqual([]);
  });
});

it('never ends a plan bought again because the one before waited for a cancel', async () => {
  const stale = async () => {
    await pg.exec(`INSERT INTO mail0_add_on_state (organization_id, plan_id, unused_at)
      VALUES ('biz', '${ADD_ON}', now() - interval '9 days')`);
  };
  // Ended elsewhere (the billing portal): forgotten the next time the owner opens the app.
  await stale();
  company.plans = [held(ADD_ON, 1)];
  await settleAddOns(db, await owner());
  expect(await marks()).toEqual([]);
  // Or as they buy it again.
  await stale();
  await billingRouter
    .createCaller({ sessionUser: { id: 'ann' } } as never)
    .checkout({ plan: ADD_ON });
  expect(await marks()).toEqual([]);
});

describe('deleting an account', () => {
  // Someone to run the business after its owner; only an owner can cancel its plans.
  beforeEach(() => pg.exec("UPDATE mail0_member SET role = 'admin' WHERE user_id = 'bo'"));

  const people = async () => (await pg.query('SELECT 1 FROM mail0_user')).rows.length;

  it('cancels with the sign-in that goes with it', async () => {
    await link('one', 'ann');
    await leaveAndDelete('ann');
    expect(await people()).toBe(1);
    expect(canceled()).toBe(true);
    expect(await marks()).toEqual([]);
  });

  it('refuses while its only owner could not cancel, and works on another try', async () => {
    await link('one', 'ann');
    const refused = expect.objectContaining({ reason: 'planStillRenews' });
    company.down = true;
    await expect(leaveAndDelete('ann')).rejects.toMatchObject({ reason: 'billingDown' });
    company.down = false;
    await signIn('ann', 'owner', '-1h');
    await expect(leaveAndDelete('ann')).rejects.toEqual(refused);
    expect(await people()).toBe(2);
    expect(canceled()).toBe(false);
    await signIn('ann', 'owner');
    await leaveAndDelete('ann');
    expect(await people()).toBe(1);
    expect(canceled()).toBe(true);
  });

  it('asks billing nothing while the option is off and the business never used it', async () => {
    env.AIINBX_LINK_APPS = '';
    company.down = true;
    await leaveAndDelete('ann');
    expect(company.asked).toBe(0);
    expect(await people()).toBe(1);
  });

  it('asks with the option off once an account is linked, or its plan waits to stop', async () => {
    env.AIINBX_LINK_APPS = '';
    company.down = true;
    const refused = { reason: 'billingDown' };
    await link('one', 'bo');
    await expect(leaveAndDelete('ann')).rejects.toMatchObject(refused);
    await remove('one');
    expect(await marks()).toHaveLength(1);
    await expect(leaveAndDelete('ann')).rejects.toMatchObject(refused);
    expect(await people()).toBe(2);
  });

  it("goes ahead when billing doesn't know the company, never on another refusal", async () => {
    await link('one', 'ann');
    for (const status of [401, 403]) {
      company.refuses = status;
      await expect(leaveAndDelete('ann')).rejects.toMatchObject({ reason: 'billingDown' });
    }
    company.refuses = 0;
    company.unlinked = true;
    await leaveAndDelete('ann');
    expect(await people()).toBe(1);
    expect(await marks()).toEqual([]);
  });

  it('goes ahead for a business with no Zitadel organization', async () => {
    await pg.exec('DELETE FROM mail0_zitadel_organization');
    await link('one', 'ann');
    await leaveAndDelete('ann');
    expect(company.asked).toBe(0);
    expect(await people()).toBe(1);
    expect(await marks()).toEqual([]);
  });

  it('cancels a plan they paid for and never used', async () => {
    await leaveAndDelete('ann');
    expect(canceled()).toBe(true);
  });

  it("cancels the plan of a member's account, which works until the plan ends", async () => {
    await link('one', 'bo');
    await link('old', 'bo', null);
    await leaveAndDelete('ann');
    expect(canceled()).toBe(true);
    expect(sent).toMatchObject([
      { to: ['bo@acme.test'], text: expect.stringContaining('until the paid period ends') },
    ]);
    expect(
      (
        await pg.query(
          "SELECT payer_id, linked_id FROM mail0_hosted_mailbox WHERE connection_id = 'one'",
        )
      ).rows,
    ).toEqual([{ payer_id: 'biz', linked_id: 'mbx_one' }]);
  });

  it('tells nobody their account ends while another plan covers it', async () => {
    company.plans = [held(ADD_ON), held('mail-pro')];
    await link('one', 'bo');
    await leaveAndDelete('ann');
    expect(canceled()).toBe(true);
    expect(sent).toEqual([]);
  });

  it('says beforehand that the only owner takes the plan with them', async () => {
    const onlyOwner = async (id: string) =>
      (await aiInbxLinkedRouter.createCaller({ sessionUser: { id } } as never).offer()).onlyOwner;
    expect(await onlyOwner('ann')).toBe(true);
    expect(await onlyOwner('bo')).toBe(false);
    await pg.exec("UPDATE mail0_member SET role = 'owner' WHERE user_id = 'bo'");
    expect(await onlyOwner('ann')).toBe(false);
  });

  it('leaves the plan to another owner', async () => {
    await pg.exec("UPDATE mail0_member SET role = 'owner' WHERE user_id = 'bo'");
    await link('one', 'bo');
    company.down = true;
    await leaveAndDelete('ann');
    expect(await people()).toBe(1);
    expect(canceled()).toBe(false);
  });

  it('refuses before anything changes, and before the confirmation email', async () => {
    await pg.exec(`INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('acme.test', 'biz', 'cloudflare');
      INSERT INTO mail0_connection (id, user_id, email, provider_id, scope, expires_at, created_at, updated_at)
        VALUES ('box', 'ann', 'ann@acme.test', 'cloudflare', '', now(), now(), now())`);
    company.down = true;
    const refused = { reason: 'billingDown' };
    await expect(leaveAndDelete('ann')).rejects.toMatchObject(refused);
    expect((await pg.query("SELECT user_id FROM mail0_connection WHERE id = 'box'")).rows).toEqual([
      { user_id: 'ann' },
    ]);
    const deleteUser = vi.fn();
    await expect(
      userRouter
        .createCaller({
          sessionUser: { id: 'ann' },
          c: { var: { auth: { api: { deleteUser } } } },
        } as never)
        .delete(),
    ).rejects.toMatchObject(refused);
    expect(deleteUser).not.toHaveBeenCalled();
  });

  it("makes a cancel left waiting by someone else's removal", async () => {
    await link('one', 'bo');
    await remove('one');
    expect(canceled()).toBe(false);
    await leaveAndDelete('ann');
    expect(canceled()).toBe(true);
  });

  it('ends the base plan with the last person in the business, refusing while it cannot', async () => {
    company.plans = [held('mail-pro')];
    await pg.exec("DELETE FROM mail0_member WHERE user_id = 'bo'");
    await signIn('ann', 'owner', '-1h');
    await expect(leaveAndDelete('ann')).rejects.toMatchObject({ reason: 'planStillRenews' });
    expect(await people()).toBe(2);
    await signIn('ann', 'owner');
    await leaveAndDelete('ann');
    expect(await people()).toBe(1);
    expect(canceled('mail-pro')).toBe(true);
  });

  it('keeps the base plan for whoever stays in the business', async () => {
    company.plans = [held('mail-pro')];
    await leaveAndDelete('ann');
    expect(await people()).toBe(1);
    expect(canceled('mail-pro')).toBe(false);
  });

  it('never keeps a member, whose owner can still cancel', async () => {
    await link('one', 'bo');
    company.down = true;
    await leaveAndDelete('bo');
    expect(await people()).toBe(1);
    expect(await marks()).toHaveLength(1);
  });
});

describe('plans held together', () => {
  it('stops an add-on another renewing plan covers, and never one that is ending', async () => {
    await link('one', 'ann');
    company.plans = [held(ADD_ON), held('mail-pro', 1)];
    await settleAddOns(db, await owner());
    expect(canceled()).toBe(false);
    company.plans = [held(ADD_ON), { ...held('mail-pro'), canceledAt: undefined }];
    await settleAddOns(db, await owner());
    expect(canceled()).toBe(false);
    company.plans = [held(ADD_ON), held('mail-pro')];
    await settleAddOns(db, await owner());
    expect(canceled()).toBe(true);
    expect(canceled('mail-pro')).toBe(false);
  });

  it('covers the account beside Outreach, and names the plan paying for it', async () => {
    company.plans = [held(ADD_ON), held('outreach')];
    expect(await linkedCover(db, 'biz', 'aiinbxLinked')).toMatchObject({
      covered: true,
      full: false,
      ending: false,
      addOn: { id: 'mail-linked-account' },
    });
    company.plans = [held(ADD_ON), held('mail-pro')];
    expect((await linkedCover(db, 'biz', 'aiinbxLinked')).addOn).toBeUndefined();
  });

  it("doesn't ask billing when a business has nothing linked", async () => {
    await settleAddOns(db, await owner());
    expect(company.asked).toBe(0);
  });
});

it('links nothing again for someone who left the business, even an account still linked', async () => {
  await link('one', 'bo');
  await pg.exec("DELETE FROM mail0_member WHERE user_id = 'bo'");
  await signedIn('one', 'bo');
  const { rows } = await pg.query('SELECT linked_id FROM mail0_hosted_mailbox');
  expect(rows).toEqual([{ linked_id: 'mbx_one' }]);
  expect(unlink).toHaveBeenCalledWith('key', 'new_one');
});

it('signs a linked account in again when the plan has no place left', async () => {
  await link('one', 'ann');
  await link('two', 'ann');
  await signedIn('one', 'ann');
  const { rows } = await pg.query(
    "SELECT linked_id FROM mail0_hosted_mailbox WHERE connection_id = 'one'",
  );
  expect(rows).toEqual([{ linked_id: 'new_one' }]);
});

it('gives the one place to the first of two ended accounts signed in again', async () => {
  await link('one', 'ann', null);
  await link('two', 'bo', null);
  await signedIn('one', 'ann');
  await signedIn('two', 'bo');
  const { rows } = await pg.query(
    'SELECT connection_id, linked_id FROM mail0_hosted_mailbox ORDER BY connection_id',
  );
  expect(rows).toEqual([
    { connection_id: 'one', linked_id: 'new_one' },
    { connection_id: 'two', linked_id: null },
  ]);
  expect(unlink.mock.calls).toEqual([['key', 'new_two']]);
});
