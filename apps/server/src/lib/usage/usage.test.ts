import {
  aiWorkflowsOf,
  assertMailboxAllowance,
  countReceived,
  linkedCover,
  MailboxLimitError,
  planCatalog,
  poolMailboxes,
  poolReport,
  postgresSendPool,
  sweepSendUsage,
  UNLIMITED,
  type Plan,
  type PoolId,
} from '.';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import { allowanceOf } from './plans';
import type { DB } from '../../db';
import { sql } from 'drizzle-orm';

vi.mock('../../env', () => ({ env: {} }));
const tellOwners = vi.hoisted(() => vi.fn(async (..._args: unknown[]) => undefined));
vi.mock('./owner-notice', () => ({ tellOwnersOfUnusedAddOn: tellOwners }));

/** A plan for the tests, apart from send-plans.json; AI Inbx is left out, so it allows none. */
const free: Plan = {
  id: 'free',
  rank: 0,
  price: { amount: 0, currency: 'USD' },
  daily: 10,
  monthly: 100,
  addresses: 10,
  attachmentPages: 0,
  aiPerMinute: 1,
  aiWorkflows: false,
  mailboxes: { cloudflare: UNLIMITED },
};

describe('postgresSendPool', () => {
  afterEach(() => vi.useRealTimers());

  it('shares one pool across a business, and keeps others apart', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL, slug text NOT NULL, logo text, metadata text, signature text, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_send_usage (pool_id text NOT NULL, day text NOT NULL, sent integer NOT NULL, PRIMARY KEY (pool_id, day));
      CREATE TABLE mail0_send_usage_sender (pool_id text NOT NULL, day text NOT NULL, mailbox_id text NOT NULL, count integer NOT NULL, PRIMARY KEY (pool_id, day, mailbox_id));
      INSERT INTO mail0_organization (id, name, slug) VALUES ('biz', 'acme.test', 'acme.test');
      INSERT INTO mail0_organization_domain VALUES ('acme.test', 'biz', 'cloudflare'), ('acme-two.test', 'biz', 'cloudflare');
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL);
      INSERT INTO mail0_connection VALUES ('a', 'ann', 'ann@acme.test'), ('b', 'bo', 'bo@Acme-Two.test'), ('g', 'cy', 'cy@acme.test'), ('x', 'stranger', 'old@acme.test'), ('s', 'me', 'me@solo.test');
      CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'owner'), ('2', 'biz', 'bo', 'member'), ('3', 'biz', 'cy', 'member');
      INSERT INTO mail0_send_usage VALUES ('business:biz', '2026-11-30', 90), ('business:biz', '2026-12-01', 5);`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    const withDb = <T>(run: (db: DB) => Promise<T>) => run(db);
    const limits = { ...free, daily: 4, monthly: 10 };
    // Two people's mailboxes on two of the business's domains, and one outside any business.
    const ann = postgresSendPool(
      withDb,
      { id: 'a', email: 'ann@acme.test', userId: 'ann' },
      { plan: () => limits },
    );
    const bo = postgresSendPool(
      withDb,
      { id: 'b', email: 'bo@Acme-Two.test', userId: 'bo' },
      { plan: () => limits },
    );
    const solo = postgresSendPool(
      withDb,
      { id: 's', email: 'me@solo.test', userId: 'me' },
      { plan: () => limits },
    );

    expect(await ann.reserve(2, new Date())).toBeNull();
    expect(await bo.reserve(2, new Date())).toBeNull();
    expect(await ann.reserve(1, new Date())).toBe('day');
    expect(await solo.reserve(4, new Date())).toBeNull();
    // Last month's days don't count; the daily sweep removes them past the retention.
    expect(await bo.usage()).toEqual({
      plan: { id: 'free', price: { amount: 0, currency: 'USD' } },
      sentToday: 4,
      dailyLimit: 4,
      sentThisMonth: 9,
      monthlyLimit: 10,
    });
    vi.setSystemTime(new Date('2026-12-16T12:00:00Z'));
    expect(await ann.reserve(2, new Date())).toBe('month');
    expect(await ann.reserve(1, new Date())).toBeNull();
    expect(
      (
        await pg.query(
          "SELECT day FROM mail0_send_usage WHERE pool_id = 'business:biz' ORDER BY day",
        )
      ).rows,
    ).toEqual([
      { day: '2026-11-30' },
      { day: '2026-12-01' },
      { day: '2026-12-15' },
      { day: '2026-12-16' },
    ]);
    expect(await solo.usage()).toMatchObject({ sentToday: 0, sentThisMonth: 4 });
    // A send that never went out gives its recipients back, on the day it was counted.
    await ann.release(1, new Date('2026-12-15T23:00:00Z'));
    expect(await bo.usage()).toMatchObject({ sentToday: 1, sentThisMonth: 9 });
    await ann.release(1, new Date());
    expect(await bo.usage()).toMatchObject({ sentToday: 0, sentThisMonth: 8 });
    // Who hears of a send: its members' mailboxes on the business's domains, or the lone mailbox.
    expect((await poolMailboxes(db, 'business:biz')).sort()).toEqual(['a', 'b', 'g']);
    expect(await poolMailboxes(db, 'mailbox:s')).toEqual(['s']);
    await expect(poolMailboxes(db, 'team:x' as PoolId)).rejects.toThrow(
      'Not a business or mailbox or marketing id',
    );
    // Each count and refund is reported, and a listener that throws doesn't fail the send.
    const heard: string[] = [];
    const told = postgresSendPool(
      withDb,
      { id: 's', email: 'me@solo.test', userId: 'me' },
      {
        plan: () => limits,
        onChange: (pool) => {
          heard.push(pool);
          throw new Error('listener broke');
        },
      },
    );
    expect(await told.reserve(1, new Date())).toBeNull();
    await told.release(1, new Date());
    expect(heard).toEqual(['mailbox:s', 'mailbox:s']);
    await pg.close();
  });

  it("keeps a non-member's mailbox on a business's domain out of the business's pool", async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_send_usage (pool_id text NOT NULL, day text NOT NULL, sent integer NOT NULL, PRIMARY KEY (pool_id, day));
      CREATE TABLE mail0_send_usage_sender (pool_id text NOT NULL, day text NOT NULL, mailbox_id text NOT NULL, count integer NOT NULL, PRIMARY KEY (pool_id, day, mailbox_id));
      CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      INSERT INTO mail0_organization_domain VALUES ('acme.test', 'biz', 'cloudflare');
      INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'owner');`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    const withDb = <T>(run: (db: DB) => Promise<T>) => run(db);
    const heard: string[] = [];
    const listen = {
      plan: () => ({ ...free, daily: 4, monthly: 10 }),
      onChange: (pool: string) => heard.push(pool),
    };
    const stranger = postgresSendPool(
      withDb,
      { id: 'x', email: 'old@Acme.test', userId: 'stranger' },
      listen,
    );
    const ann = postgresSendPool(
      withDb,
      { id: 'a', email: 'ann@acme.test', userId: 'ann' },
      listen,
    );

    expect(await stranger.reserve(3, new Date())).toBeNull();
    expect(await ann.reserve(1, new Date())).toBeNull();
    expect(heard).toEqual(['mailbox:x', 'business:biz']);
    expect(await ann.usage()).toMatchObject({ sentToday: 1 });
    expect(await stranger.usage()).toMatchObject({ sentToday: 3 });
    await pg.close();
  });

  it('attributes each count and refund to the mailbox that sent, in the same transaction', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text);
      CREATE TABLE mail0_send_usage (pool_id text NOT NULL, day text NOT NULL, sent integer NOT NULL, PRIMARY KEY (pool_id, day));
      CREATE TABLE mail0_send_usage_sender (pool_id text NOT NULL, day text NOT NULL, mailbox_id text NOT NULL, count integer NOT NULL, PRIMARY KEY (pool_id, day, mailbox_id));
      INSERT INTO mail0_organization_domain VALUES ('acme.test', 'biz', 'cloudflare');
      INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'owner'), ('2', 'biz', 'bo', 'member');
      INSERT INTO mail0_connection VALUES ('a', 'ann', 'ann@acme.test', 'Ann'), ('b', 'bo', 'bo@acme.test', 'Bo');
      INSERT INTO mail0_send_usage VALUES ('business:biz', '2026-11-30', 7), ('business:biz', '2026-12-01', 1);
      INSERT INTO mail0_send_usage_sender VALUES ('business:biz', '2026-11-30', 'a', 7), ('business:biz', '2026-12-01', 'gone', 1);`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    const withDb = <T>(run: (db: DB) => Promise<T>) => run(db);
    const plan = () => ({ ...free, daily: 5, monthly: 20 });
    const ann = postgresSendPool(
      withDb,
      { id: 'a', email: 'ann@acme.test', userId: 'ann' },
      { plan },
    );
    const bo = postgresSendPool(withDb, { id: 'b', email: 'bo@acme.test', userId: 'bo' }, { plan });
    const senders = async () =>
      (
        await pg.query(
          'SELECT day, mailbox_id, count FROM mail0_send_usage_sender ORDER BY day, mailbox_id',
        )
      ).rows;

    expect(await ann.reserve(2, new Date())).toBeNull();
    expect(await bo.reserve(1, new Date())).toBeNull();
    expect(await ann.reserve(1, new Date())).toBeNull();
    // Refused by the pool's limit: counted nowhere, for no one.
    expect(await bo.reserve(2, new Date())).toBe('day');
    // A refund comes off the sender who reserved it.
    await bo.release(1, new Date());
    // Last month's rows stay until the sweep; they count toward nothing.
    expect(await senders()).toEqual([
      { day: '2026-11-30', mailbox_id: 'a', count: 7 },
      { day: '2026-12-01', mailbox_id: 'gone', count: 1 },
      { day: '2026-12-15', mailbox_id: 'a', count: 3 },
      { day: '2026-12-15', mailbox_id: 'b', count: 0 },
    ]);
    // Limits still read only the pool total.
    expect(await bo.usage()).toMatchObject({ sentToday: 3, sentThisMonth: 4 });

    const report = await poolReport(db, 'business:biz', plan);
    expect(report).toEqual({
      day: '2026-12-15',
      plan: { id: 'free', daily: 5, monthly: 20 },
      days: [
        { day: '2026-12-01', sent: 1 },
        { day: '2026-12-15', sent: 3 },
      ],
      senders: [
        { mailboxId: 'a', email: 'ann@acme.test', name: 'Ann', userId: 'ann', today: 3, month: 3 },
        { mailboxId: 'gone', email: null, name: null, userId: null, today: 0, month: 1 },
        { mailboxId: 'b', email: 'bo@acme.test', name: 'Bo', userId: 'bo', today: 0, month: 0 },
      ],
    });
    // Another pool's report sees none of it.
    expect(await poolReport(db, 'business:other', plan)).toMatchObject({ days: [], senders: [] });
    await pg.close();
  });
});

describe("a provider's own limits (send-plans.json mailboxLimits)", () => {
  const setup = async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY);
      INSERT INTO mail0_organization VALUES ('biz');
      CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, provider_id text NOT NULL);
      CREATE TABLE mail0_hosted_mailbox (address text PRIMARY KEY, connection_id text NOT NULL, payer_id text, linked_id text);
      CREATE TABLE mail0_zitadel_organization (zitadel_org_id text PRIMARY KEY, organization_id text NOT NULL, add_on_unused_at timestamp);
      INSERT INTO mail0_zitadel_organization VALUES ('org1', 'biz');
      CREATE TABLE mail0_send_usage (pool_id text NOT NULL, day text NOT NULL, sent integer NOT NULL, PRIMARY KEY (pool_id, day));
      CREATE TABLE mail0_send_usage_sender (pool_id text NOT NULL, day text NOT NULL, mailbox_id text NOT NULL, count integer NOT NULL, PRIMARY KEY (pool_id, day, mailbox_id));
      CREATE TABLE mail0_hosted_delivery_event (event_id text PRIMARY KEY, connection_id text, created_at timestamp NOT NULL);
      INSERT INTO mail0_organization_domain VALUES ('cold.test', 'biz', 'aiinbx');
      INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'owner');
      INSERT INTO mail0_connection VALUES ('l1', 'ann', 'ann@gmail.test', 'Ann', 'aiinbxLinked');
      INSERT INTO mail0_hosted_mailbox VALUES ('ann@gmail.test', 'l1', 'biz', 'mbx_1');`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    return { pg, db, withDb: <T>(run: (db: DB) => Promise<T>) => run(db) };
  };
  const pro = { ...free, daily: 1000, monthly: 100_000 };

  it("hold an outreach mailbox below a bigger plan, and leave the business's other mail to the plan", async () => {
    const { pg, db, withDb } = await setup();
    const plan = () => pro;
    const cold = postgresSendPool(
      withDb,
      { id: 'o', email: 'go@cold.test', userId: 'ann', providerId: 'aiinbx' },
      { plan },
    );
    const desk = postgresSendPool(
      withDb,
      { id: 'd', email: 'desk@cold.test', userId: 'ann', providerId: 'cloudflare' },
      { plan },
    );
    const own = planCatalog.mailboxLimits('aiinbx')!;
    expect(await desk.reserve(own.daily + 1, new Date())).toBeNull();
    expect(await cold.reserve(own.daily, new Date())).toBeNull();
    expect(await cold.reserve(1, new Date())).toBe('day');
    expect(await desk.reserve(1, new Date())).toBeNull();
    expect(await cold.usage()).toMatchObject({ sentToday: own.daily, dailyLimit: own.daily });
    expect(await desk.usage()).toMatchObject({ dailyLimit: 1000 });
    expect((await poolReport(db, 'business:biz', plan)).senders).toHaveLength(2);
    await pg.close();
  });

  it("give a linked account a pool of its own, its payer's plan and a received limit", async () => {
    const { pg, db, withDb } = await setup();
    const linked = {
      id: 'l1',
      email: 'ann@gmail.test',
      userId: 'ann',
      payerId: 'biz',
      providerId: 'aiinbxLinked' as const,
    };
    const own = planCatalog.mailboxLimits('aiinbxLinked')!;
    const asked: string[] = [];
    // The free plan's own limits are smaller: a linked account gets the provider's in full.
    const pool = postgresSendPool(withDb, linked, {
      plan: (_db, holder) => {
        asked.push(holder);
        return free;
      },
    });
    expect(await pool.reserve(own.daily, new Date())).toBeNull();
    expect(await pool.reserve(1, new Date())).toBe('day');
    expect(new Set(asked)).toEqual(new Set(['business:biz']));

    const count = (eventId: string, payerId: string | null = 'biz') =>
      countReceived(db, { ...linked, payerId, eventId });
    expect(await count('ev1')).toBe(true);
    await db.execute(
      sql`UPDATE mail0_send_usage SET sent = ${own.received! - 1} WHERE pool_id = 'received:l1'`,
    );
    expect(await count('ev2')).toBe(true);
    // A repeated webhook counts nothing.
    expect(await count('ev2')).toBe(true);
    // Nobody pays once its person left the business.
    expect(await count('ev2', null)).toBe(false);
    expect(await count('ev3')).toBe(false);
    // Receiving never uses up what it may send.
    expect(await pool.usage()).toMatchObject({ sentThisMonth: own.daily });

    // One place on the payer's plan, taken by the account it already pays for.
    const one = () => ({ ...free, mailboxes: { aiinbxLinked: 1 } });
    await expect(
      assertMailboxAllowance(db, { ...linked, email: 'two@gmail.test' }, one),
    ).rejects.toBeInstanceOf(MailboxLimitError);
    // With no billing provider nothing is asked for.
    expect(await linkedCover(db, 'biz', 'aiinbxLinked')).toMatchObject({
      billed: false,
      covered: true,
      full: false,
      plan: { id: 'mail-linked-account' },
    });
    await pg.close();
  });

  it('count the marketing email of connected mailboxes for their business, apart from its other mail', async () => {
    const { pg, db, withDb } = await setup();
    const plan = () => pro;
    const box = (id: string) => ({ id, email: `${id}@gmail.test`, userId: 'ann' });
    const [one, two] = ['g1', 'g2'].map((id) =>
      postgresSendPool(withDb, { ...box(id), marketingFor: 'biz' }, { plan }),
    );
    const desk = postgresSendPool(withDb, { ...box('d'), email: 'd@cold.test' }, { plan });
    const { daily, monthly } = planCatalog.connectedMarketing();
    // Sent at once, the two can't take the last place together.
    const last = await Promise.all([
      one!.reserve(daily - 1, new Date()),
      two!.reserve(1, new Date()),
      two!.reserve(1, new Date()),
    ]);
    expect(last.filter((refused) => refused === 'day')).toHaveLength(1);
    expect(await desk.reserve(1, new Date())).toBeNull();
    expect(await two!.usage()).toMatchObject({
      sentToday: daily,
      dailyLimit: daily,
      monthlyLimit: monthly,
    });
    expect(await desk.usage()).toMatchObject({ sentToday: 1, dailyLimit: pro.daily });
    expect((await poolMailboxes(db, 'marketing:biz')).sort()).toEqual(['g1', 'g2']);
    await two!.release(1, new Date());
    expect(await one!.reserve(1, new Date())).toBeNull();
    await pg.close();
  });
});

describe('sweepSendUsage', () => {
  afterEach(() => vi.useRealTimers());

  it('deletes counts past the retention for every pool, never inside 31 days', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-15T12:00:00Z'));
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_send_usage (pool_id text NOT NULL, day text NOT NULL, sent integer NOT NULL, PRIMARY KEY (pool_id, day));
      CREATE TABLE mail0_send_usage_sender (pool_id text NOT NULL, day text NOT NULL, mailbox_id text NOT NULL, count integer NOT NULL, PRIMARY KEY (pool_id, day, mailbox_id));
      INSERT INTO mail0_send_usage VALUES ('business:a', '2026-09-01', 1), ('mailbox:b', '2026-11-01', 1), ('mailbox:b', '2026-11-20', 1);
      INSERT INTO mail0_send_usage_sender VALUES ('business:a', '2026-09-01', 'm', 1), ('business:a', '2026-11-20', 'm', 1);`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    const days = async () => [
      ...(
        await pg.query<{ day: string }>('SELECT day FROM mail0_send_usage ORDER BY day')
      ).rows.map((r) => r.day),
      ...(
        await pg.query<{ day: string }>('SELECT day FROM mail0_send_usage_sender ORDER BY day')
      ).rows.map((r) => 's' + r.day),
    ];

    await sweepSendUsage(db); // default 62 days: before 2026-10-14
    expect(await days()).toEqual(['2026-11-01', '2026-11-20', 's2026-11-20']);
    await sweepSendUsage(db, '1'); // floored to 31 days: before 2026-11-14
    expect(await days()).toEqual(['2026-11-20', 's2026-11-20']);
  });
});

describe('plans without a billing provider', () => {
  it("puts a holder on its mail types' highest-ranked plan, else the default", async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, provider_id text NOT NULL);
      CREATE TABLE mail0_send_usage (pool_id text NOT NULL, day text NOT NULL, sent integer NOT NULL, PRIMARY KEY (pool_id, day));
      CREATE TABLE mail0_send_usage_sender (pool_id text NOT NULL, day text NOT NULL, mailbox_id text NOT NULL, count integer NOT NULL, PRIMARY KEY (pool_id, day, mailbox_id));
      INSERT INTO mail0_organization_domain VALUES ('acme.test', 'biz', 'cloudflare'), ('cold.test', 'biz', 'aiinbx'), ('plain.test', 'plain', 'cloudflare');
      INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'owner'), ('2', 'plain', 'cy', 'owner');
      INSERT INTO mail0_connection VALUES ('a', 'ann', 'ann@acme.test', 'Ann', 'cloudflare'), ('o', 'ann', 'go@cold.test', 'Go', 'aiinbx'), ('c', 'cy', 'cy@plain.test', 'Cy', 'cloudflare'), ('s', 'solo', 'me@solo.test', 'Me', 'aiinbx');`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    const withDb = <T>(run: (db: DB) => Promise<T>) => run(db);
    const planOf = async (pool: `business:${string}`) => (await poolReport(db, pool)).plan;
    const outreach = { id: 'outreach', daily: 100, monthly: 1000 };
    const free = { id: 'free', daily: 10, monthly: 100 };

    // An outreach mailbox puts the whole business on Outreach; business mail alone stays Free.
    expect(await planOf('business:biz')).toEqual(outreach);
    expect(await planOf('business:plain')).toEqual(free);
    expect(await planOf('business:none')).toEqual(free);
    // Outside a business the owner holds the plan: their outreach mailbox puts their sends on it.
    const solo = postgresSendPool(withDb, { id: 's', email: 'me@solo.test', userId: 'solo' });
    expect(await solo.usage()).toMatchObject({ dailyLimit: 100, monthlyLimit: 1000 });
    await pg.close();
  });
});

describe('assertMailboxAllowance', () => {
  const setup = async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, provider_id text NOT NULL);
      INSERT INTO mail0_organization_domain VALUES ('cold.test', 'biz', 'aiinbx');
      INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'owner'), ('2', 'biz', 'bo', 'member');
      INSERT INTO mail0_connection VALUES ('a1', 'ann', 'one@cold.test', 'aiinbx'), ('a2', 'ann', 'ann@cold.test', 'cloudflare'), ('x1', 'stranger', 'old@cold.test', 'aiinbx');`);
    return { pg, db: drizzle(pg, { schema }) as unknown as DB };
  };
  const twoAiInbx = () => ({
    ...free,
    mailboxes: { ...free.mailboxes, aiinbx: 2 },
  });
  // What createHostedMailbox does: check, then insert, in one transaction.
  const create = (
    db: DB,
    id: string,
    userId: string,
    email: string,
    plan: () => Plan | Promise<Plan> = twoAiInbx,
  ) =>
    db.transaction(async (tx) => {
      await assertMailboxAllowance(tx, { userId, email, providerId: 'aiinbx' }, plan);
      await tx.execute(
        sql`INSERT INTO mail0_connection VALUES (${id}, ${userId}, ${email}, 'aiinbx')`,
      );
    });

  it("lets only one of two parallel creates take the business's last place", async () => {
    const { pg, db } = await setup();
    // The business holds one of two (ann's); the stranger's mailbox on its domain isn't its.
    const results = await Promise.allSettled([
      create(db, 'n1', 'ann', 'two@cold.test'),
      create(db, 'n2', 'bo', 'bo@cold.test'),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const [refused] = results.filter((r) => r.status === 'rejected');
    expect((refused as PromiseRejectedResult).reason).toBeInstanceOf(MailboxLimitError);
    expect(
      (await pg.query("SELECT id FROM mail0_connection WHERE id LIKE 'n%'")).rows,
    ).toHaveLength(1);
    await pg.close();
  });

  it("counts a user's own mailboxes outside any business, and follows the plan", async () => {
    const { pg, db } = await setup();
    const oneAiInbx = () => ({
      ...free,
      mailboxes: { ...free.mailboxes, aiinbx: 1 },
    });
    await create(db, 's1', 'solo', 'me@solo.test', oneAiInbx);
    await expect(create(db, 's2', 'solo', 'you@solo.test', oneAiInbx)).rejects.toBeInstanceOf(
      MailboxLimitError,
    );
    // A provider the plan leaves out may hold none; an unlimited one any number.
    await expect(create(db, 'f1', 'free', 'me@free.test', () => free)).rejects.toBeInstanceOf(
      MailboxLimitError,
    );
    await db.transaction((tx) =>
      assertMailboxAllowance(
        tx,
        { userId: 'free', email: 'me@free.test', providerId: 'cloudflare' },
        () => free,
      ),
    );
    // Unlimited takes neither a count nor a lock: one holding none still creates.
    const unlimited = () => ({
      ...free,
      mailboxes: { ...free.mailboxes, aiinbx: UNLIMITED },
    });
    await create(db, 'u1', 'solo', 'more@solo.test', unlimited);
    await create(db, 'u2', 'solo', 'most@solo.test', unlimited);
    await pg.close();
  });

  it("lets a billing provider's Outreach plan create its outreach mailbox", async () => {
    const { pg, db } = await setup();
    const billedOutreach = async () => planCatalog.plans().outreach!;
    await create(db, 'o1', 'solo', 'one@solo.test', billedOutreach);
    // Its allowance comes from send-plans.json, so the next one past it is refused.
    const allowed = allowanceOf(await billedOutreach(), 'aiinbx') as number;
    for (let i = 2; i <= allowed; i++)
      await create(db, `o${i}`, 'solo', `n${i}@solo.test`, billedOutreach);
    await expect(
      create(db, 'over', 'solo', 'over@solo.test', billedOutreach),
    ).rejects.toBeInstanceOf(MailboxLimitError);
    await pg.close();
  });

  it('runs the AI mail workflows for anyone with no billing provider', async () => {
    expect(await aiWorkflowsOf({} as DB, 'business:biz')).toBe(true);
  });

  it('refuses nothing with no billing provider, though the free plan allows no AI Inbx', async () => {
    const { pg, db } = await setup();
    await db.transaction((tx) =>
      assertMailboxAllowance(tx, { userId: 'ann', email: 'more@cold.test', providerId: 'aiinbx' }),
    );
    await pg.close();
  });
});
