import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
const broadcastChatMessage = vi.fn();
const delivered: string[] = [];

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../services', () => ({ redis: () => ({}) }));
vi.mock('../server-utils', () => ({
  getZeroAgent: async (id: string) => ({ deliverMail: async () => void delivered.push(id) }),
  getZeroSocketAgent: async () => ({ broadcastChatMessage }),
  withDb: <T>(run: (db: DB) => Promise<T>) => run(db),
}));

const { hostedMailboxHooks } = await import('./hosted');
const hooks = hostedMailboxHooks({ id: 'c1', email: 'me@solo.test', userId: 'u1' });
const at = new Date();
const counted = async () =>
  (
    await pg.query<{ sent: number }>(
      'SELECT coalesce(sum(sent), 0)::int AS sent FROM mail0_send_usage',
    )
  ).rows[0]!.sent;
const reserve = () =>
  hooks.sendPool.reserve(1, at).then(
    () => 'counted',
    (error: { code?: string }) => error.code,
  );

beforeAll(async () => {
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL, slug text NOT NULL, logo text, metadata text, signature text, created_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_send_usage (pool_id text NOT NULL, day text NOT NULL, sent integer NOT NULL, PRIMARY KEY (pool_id, day));
    CREATE TABLE mail0_send_usage_sender (pool_id text NOT NULL, day text NOT NULL, mailbox_id text NOT NULL, count integer NOT NULL, PRIMARY KEY (pool_id, day, mailbox_id));
    CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, provider_id text NOT NULL);
    CREATE TABLE mail0_hosted_address (address text PRIMARY KEY, connection_id text, deleted_at timestamp);
    CREATE TABLE mail0_hosted_mailbox (address text PRIMARY KEY, connection_id text NOT NULL UNIQUE, domain text NOT NULL, status text NOT NULL DEFAULT 'active', daily_send_limit integer NOT NULL DEFAULT 10, monthly_send_limit integer NOT NULL DEFAULT 100, delivery_problems integer NOT NULL DEFAULT 0, linked_account text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());`);
});

beforeEach(() => {
  broadcastChatMessage.mockClear();
  return pg.exec(`DELETE FROM mail0_send_usage; DELETE FROM mail0_send_usage_sender; DELETE FROM mail0_hosted_mailbox;
    INSERT INTO mail0_hosted_mailbox (address, connection_id, domain) VALUES ('me@solo.test', 'c1', 'solo.test');`);
});

afterAll(() => pg.close());

describe('hostedMailboxHooks send pool guard', () => {
  it('counts a send only while the mailbox is active, and fails closed without a record', async () => {
    expect(await reserve()).toBe('counted');
    await pg.exec("UPDATE mail0_hosted_mailbox SET status = 'suspended'");
    expect(await reserve()).toBe('E_MAILBOX_SUSPENDED');
    await pg.exec('DELETE FROM mail0_hosted_mailbox');
    expect(await reserve()).toBe('E_MAILBOX_MISSING');
    expect(await counted()).toBe(1);
    expect(await hooks.readStatus()).toBeNull();
  });

  // PGlite is one connection, so transactions run one after another here: this proves the
  // guard and the count share a transaction, not how Postgres row locks interleave.
  it('counts no send once the suspending problem has committed', async () => {
    await pg.exec('UPDATE mail0_hosted_mailbox SET delivery_problems = 4');
    const inFlight = [reserve(), reserve(), hooks.onDeliveryProblem!('E_HARD_BOUNCE'), reserve()];
    const results = await Promise.all(inFlight);
    expect(await hooks.readStatus()).toBe('suspended');
    const after = await Promise.all([reserve(), reserve(), reserve()]);
    expect(after).toEqual(['E_MAILBOX_SUSPENDED', 'E_MAILBOX_SUSPENDED', 'E_MAILBOX_SUSPENDED']);
    // Every send counted is one that passed the guard, and nothing else was counted.
    expect(await counted()).toBe(results.filter((result) => result === 'counted').length);
  });

  it('tells the mailbox when a problem suspends it, and only then', async () => {
    await pg.exec('UPDATE mail0_hosted_mailbox SET delivery_problems = 3');
    await hooks.onDeliveryProblem!('E_HARD_BOUNCE');
    await hooks.onDeliveryProblem!('E_HARD_BOUNCE');
    await hooks.onDeliveryProblem!('E_HARD_BOUNCE');
    await vi.waitFor(() =>
      expect(broadcastChatMessage).toHaveBeenCalledWith({ type: 'zero_mail_usage' }),
    );
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(broadcastChatMessage).toHaveBeenCalledTimes(1);
  });
});

it('delivers once to a mailbox written to at two of its addresses', async () => {
  await pg.exec(`INSERT INTO mail0_connection VALUES ('c1', 'u1', 'me@solo.test', 'cloudflare');
    INSERT INTO mail0_hosted_address VALUES ('sales@solo.test', 'c1', null), ('old@solo.test', 'c1', now());`);
  const to = ['Me@solo.test', 'sales@solo.test', 'old@solo.test', 'friend@else.test'];
  const reached = await hooks.local!.deliver(to, new Uint8Array());
  expect(reached.sort()).toEqual(['Me@solo.test', 'sales@solo.test']);
  expect(delivered).toEqual(['c1']);
});
