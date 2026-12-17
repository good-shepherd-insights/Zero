import {
  mailboxStatus,
  reactivateMailbox,
  recordDeliveryProblem,
  suspendAfterProblems,
  sweepDeliveryEvents,
  deliveryEventRetentionDays,
  transitionMailbox,
  type MailboxStatus,
} from './mailboxes';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';
import { env } from '../../env';

vi.mock('../../env', () => ({ env: {} }));

let pg: PGlite;
let db: DB;

const problems = async () =>
  (
    await pg.query<{ delivery_problems: number }>(
      "SELECT delivery_problems FROM mail0_cloudflare_mailbox WHERE connection_id = 'c1'",
    )
  ).rows[0]!.delivery_problems;

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(
    `CREATE TABLE mail0_cloudflare_mailbox (address text PRIMARY KEY, connection_id text NOT NULL UNIQUE, domain text NOT NULL, status text NOT NULL DEFAULT 'active', daily_send_limit integer NOT NULL DEFAULT 10, monthly_send_limit integer NOT NULL DEFAULT 100, delivery_problems integer NOT NULL DEFAULT 0, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_cloudflare_delivery_event (event_id text PRIMARY KEY, created_at timestamp NOT NULL);`,
  );
  db = drizzle(pg, { schema }) as unknown as DB;
});

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  await pg.exec(`DELETE FROM mail0_cloudflare_mailbox; DELETE FROM mail0_cloudflare_delivery_event;
    INSERT INTO mail0_cloudflare_mailbox (address, connection_id, domain) VALUES ('me@biz.test', 'c1', 'biz.test');`);
});

afterEach(() => vi.restoreAllMocks());

afterAll(() => pg.close());

describe('mailbox status', () => {
  it('suspends at the threshold, and reactivation clears the count so it is not re-suspended', async () => {
    for (let i = 1; i < suspendAfterProblems(); i++)
      await recordDeliveryProblem(db, 'c1', 'E_HARD_BOUNCE');
    expect(await mailboxStatus(db, 'c1')).toBe('active');
    await recordDeliveryProblem(db, 'c1', 'E_COMPLAINT');
    expect(await mailboxStatus(db, 'c1')).toBe('suspended');
    // Problems after suspension still count, but suspend nothing twice.
    await recordDeliveryProblem(db, 'c1', 'E_COMPLAINT');
    expect(console.warn).toHaveBeenCalledTimes(1);

    expect(await reactivateMailbox(db, 'c1')).toBe(true);
    expect(await mailboxStatus(db, 'c1')).toBe('active');
    expect(await problems()).toBe(0);
    await recordDeliveryProblem(db, 'c1', 'E_HARD_BOUNCE');
    expect(await mailboxStatus(db, 'c1')).toBe('active');
    expect(await problems()).toBe(1);
  });

  it('counts a redelivered event once, and an event without an id each time', async () => {
    await recordDeliveryProblem(db, 'c1', 'E_HARD_BOUNCE', 'ev1');
    await recordDeliveryProblem(db, 'c1', 'E_HARD_BOUNCE', 'ev1');
    expect(await problems()).toBe(1);
    await recordDeliveryProblem(db, 'c1', 'E_SUPPRESSED');
    await recordDeliveryProblem(db, 'c1', 'E_SUPPRESSED');
    expect(await problems()).toBe(3);
  });

  it('suspends on a redelivery when the run that counted died before suspending', async () => {
    await pg.exec(
      `UPDATE mail0_cloudflare_mailbox SET delivery_problems = ${suspendAfterProblems()};
       INSERT INTO mail0_cloudflare_delivery_event VALUES ('ev9', now())`,
    );
    expect(await recordDeliveryProblem(db, 'c1', 'E_HARD_BOUNCE', 'ev9')).toBe(true);
    expect(await problems()).toBe(suspendAfterProblems());
  });

  it('keeps the event id when the mailbox is gone, counting nothing', async () => {
    await pg.exec('DELETE FROM mail0_cloudflare_mailbox');
    expect(await recordDeliveryProblem(db, 'c1', 'E_HARD_BOUNCE', 'ev2')).toBe(false);
    const kept = await pg.query(
      "SELECT 1 FROM mail0_cloudflare_delivery_event WHERE event_id = 'ev2'",
    );
    expect(kept.rows).toHaveLength(1);
  });

  it('sweeps event ids past the retention only', async () => {
    await pg.exec(`INSERT INTO mail0_cloudflare_delivery_event VALUES
      ('old', now() - interval '15 days'), ('new', now() - interval '13 days')`);
    await sweepDeliveryEvents(db);
    const left = await pg.query<{ event_id: string }>(
      'SELECT event_id FROM mail0_cloudflare_delivery_event',
    );
    expect(left.rows.map((r) => r.event_id)).toEqual(['new']);
  });

  it('never sweeps everything on a zero or negative retention', async () => {
    for (const days of ['0', '-3']) {
      env.HOSTED_DELIVERY_EVENT_RETENTION_DAYS = days;
      expect(deliveryEventRetentionDays()).toBe(14);
    }
    delete env.HOSTED_DELIVERY_EVENT_RETENTION_DAYS;
  });

  // PGlite is one connection, so the two run one after the other: this checks the
  // `WHERE status = 'suspended'` guard turns the second into a no-op, not real concurrency.
  it('reactivates once when asked twice (the status guard makes the second a no-op)', async () => {
    await pg.exec(
      "UPDATE mail0_cloudflare_mailbox SET status = 'suspended', delivery_problems = 7",
    );
    const results = await Promise.all([reactivateMailbox(db, 'c1'), reactivateMailbox(db, 'c1')]);
    expect(results.sort()).toEqual([false, true]);
    expect(await mailboxStatus(db, 'c1')).toBe('active');
  });

  it('changes nothing when the mailbox is not in the state the transition starts from', async () => {
    await pg.exec('UPDATE mail0_cloudflare_mailbox SET delivery_problems = 3');
    expect(await reactivateMailbox(db, 'c1')).toBe(false);
    expect(await problems()).toBe(3);
    expect(await reactivateMailbox(db, 'missing')).toBe(false);
    expect(await mailboxStatus(db, 'missing')).toBeNull();
  });

  it('rejects transitions the table does not list', async () => {
    // @ts-expect-error active -> active is not a transition
    await expect(transitionMailbox(db, 'c1', 'active', 'active')).rejects.toThrow(
      'cannot go from active to active',
    );
    // A `from` only known as some status compiles with any `to`; the runtime check holds.
    const from = 'suspended' as MailboxStatus;
    await expect(transitionMailbox(db, 'c1', from, 'suspended')).rejects.toThrow(
      'cannot go from suspended to suspended',
    );
    // An unknown status (as a bad row could hold) is refused, not a crash on undefined.
    await expect(
      transitionMailbox(db, 'c1', 'archived' as MailboxStatus, 'active'),
    ).rejects.toThrow('cannot go from archived to active');
    expect(await mailboxStatus(db, 'c1')).toBe('active');
  });
});
