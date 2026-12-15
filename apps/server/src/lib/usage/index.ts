/**
 * Sending usage. Every mailbox in a business draws from one pool, the business's; a mailbox
 * outside any business is its own pool. A pool's plan sets its limits. Drivers see only the
 * SendPool interface, so a central billing service can own the pool later.
 */
import { and, eq, gte, lt, sql } from 'drizzle-orm';
import { connection, member, organizationDomain, sendUsage } from '../../db/schema';
import { findBusiness } from '../teams';
import type { DB } from '../../db';

/** Recipients a pool may send to per UTC day and per UTC calendar month, by plan. */
export const SEND_PLANS = {
  free: { daily: 10, monthly: 100 },
} as const;

export type SendLimits = { daily: number; monthly: number };

export interface SendUsage {
  sentToday: number;
  dailyLimit: number;
  sentThisMonth: number;
  monthlyLimit: number;
}

export interface SendPool {
  /** Counts `recipients` against the pool, or returns the period whose limit they'd pass. */
  reserve(recipients: number): Promise<'day' | 'month' | null>;
  /** Gives back `recipients` reserved at `countedAt` that were never sent. */
  release(recipients: number, countedAt: Date): Promise<void>;
  usage(): Promise<SendUsage>;
}

/**
 * The plan a pool is on.
 * shortcut: every pool is on the free plan until plans exist; then this looks the pool's up.
 */
const planOf = (_pool: string): SendLimits => SEND_PLANS.free;

type WithDb = <T>(run: (db: DB) => Promise<T>) => Promise<T>;

/** The pool a mailbox sends from: its business's, or its own. */
const poolOf = async (db: Pick<DB, 'select'>, mailbox: { id: string; email: string }) => {
  const found = await findBusiness(db, mailbox.email.split('@')[1] ?? '');
  return found ? `business:${found.business.id}` : `mailbox:${mailbox.id}`;
};

/** The mailboxes drawing from `mailbox`'s pool: itself, or every member's on its business's domains. */
export const poolMailboxes = async (db: Pick<DB, 'select'>, mailbox: { id: string; email: string }) => {
  const found = await findBusiness(db, mailbox.email.split('@')[1] ?? '');
  if (!found) return [mailbox.id];
  const rows = await db
    .select({ id: connection.id })
    .from(connection)
    .innerJoin(
      organizationDomain,
      eq(organizationDomain.domain, sql`lower(split_part(${connection.email}, '@', 2))`),
    )
    .innerJoin(
      member,
      and(eq(member.userId, connection.userId), eq(member.organizationId, organizationDomain.organizationId)),
    )
    .where(eq(organizationDomain.organizationId, found.business.id));
  return rows.map((r) => r.id);
};

const used = async (db: Pick<DB, 'select'>, pool: string, day: string) => {
  const [row] = await db
    .select({
      today: sql<number>`coalesce(sum(case when ${sendUsage.day} = ${day} then ${sendUsage.sent} end), 0)::int`,
      month: sql<number>`coalesce(sum(${sendUsage.sent}), 0)::int`,
    })
    .from(sendUsage)
    .where(and(eq(sendUsage.poolId, pool), gte(sendUsage.day, day.slice(0, 8) + '01')));
  return { today: row?.today ?? 0, month: row?.month ?? 0 };
};

const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const today = () => dayOf(new Date());

/**
 * The Postgres pool for `mailbox`. Reserving takes a lock on the pool for its transaction, so
 * mailboxes of one business sending at once can't pass its limit together.
 */
export const postgresSendPool = (
  withDb: WithDb,
  mailbox: { id: string; email: string },
  plan: (pool: string) => SendLimits = planOf,
): SendPool => ({
  reserve: (recipients) =>
    withDb((db) =>
      db.transaction(async (tx) => {
        const pool = await poolOf(tx, mailbox);
        const day = today();
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${pool}))`);
        const sent = await used(tx, pool, day);
        const limits = plan(pool);
        if (sent.today + recipients > limits.daily) return 'day';
        if (sent.month + recipients > limits.monthly) return 'month';
        await tx
          .insert(sendUsage)
          .values({ poolId: pool, day, sent: recipients })
          .onConflictDoUpdate({
            target: [sendUsage.poolId, sendUsage.day],
            set: { sent: sql`${sendUsage.sent} + ${recipients}` },
          });
        // Only this month's days count.
        await tx
          .delete(sendUsage)
          .where(and(eq(sendUsage.poolId, pool), lt(sendUsage.day, day.slice(0, 8) + '01')));
        // One line per send: the trail of what each pool used.
        console.info('[usage] send counted', { pool, recipients, today: sent.today + recipients });
        return null;
      }),
    ),
  release: (recipients, countedAt) =>
    withDb(async (db) => {
      if (!recipients) return;
      const pool = await poolOf(db, mailbox);
      await db
        .update(sendUsage)
        .set({ sent: sql`greatest(${sendUsage.sent} - ${recipients}, 0)` })
        .where(and(eq(sendUsage.poolId, pool), eq(sendUsage.day, dayOf(countedAt))));
      console.info('[usage] send refunded', { pool, recipients });
    }),
  usage: () =>
    withDb(async (db) => {
      const pool = await poolOf(db, mailbox);
      const [sent, limits] = [await used(db, pool, today()), plan(pool)];
      return {
        sentToday: sent.today,
        dailyLimit: limits.daily,
        sentThisMonth: sent.month,
        monthlyLimit: limits.monthly,
      };
    }),
});
