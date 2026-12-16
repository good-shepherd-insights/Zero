/**
 * Sending usage. Every mailbox in a business draws from one pool, the business's; a mailbox
 * outside any business is its own pool. A pool's plan sets its limits. Drivers see only the
 * SendPool interface, so a central billing service can own the pool later.
 */
import { connection, sendUsage, sendUsageSender } from '../../db/schema';
import { and, asc, count, eq, exists, gte, lt, sql } from 'drizzle-orm';
import type { MailProviderId } from '../mail-providers/ids';
import { memberBusiness } from '../teams';
import { logError } from '../log-error';
import { envInt } from '../env-values';
import type { DB } from '../../db';
import { env } from '../../env';

type SendLimits = { daily: number; monthly: number };

/** A plan's mailbox allowance for one provider: a count, or no limit. */
export const UNLIMITED = 'unlimited' as const;
type Allowance = number | typeof UNLIMITED;

/**
 * A plan: what it is called and costs a month, recipients per UTC day and calendar month,
 * attachment pages each mailbox may turn into text a month, and mailboxes it may hold per provider.
 */
export type Plan = SendLimits & {
  name: string;
  price: { amount: number; currency: string };
  attachmentPages: number;
  mailboxes: Record<MailProviderId, Allowance>;
};

/** Each plan's limits; the only source of mailbox allowances. */
export const SEND_PLANS = {
  free: {
    name: 'Free',
    price: { amount: 0, currency: 'USD' },
    daily: 10,
    monthly: 100,
    attachmentPages: 0,
    mailboxes: {
      google: UNLIMITED,
      microsoft: UNLIMITED,
      imap: UNLIMITED,
      cloudflare: UNLIMITED,
      aiinbx: 0,
    },
  },
  /**
   * Cold email: $5 a month for 1,000 a month, at most 100 a day.
   * shortcut: mail received should count against the 1,000 too; only sends count so far.
   */
  outreach: {
    name: 'Outreach',
    price: { amount: 5, currency: 'USD' },
    daily: 100,
    monthly: 1000,
    attachmentPages: 10,
    get mailboxes() {
      return {
        google: UNLIMITED,
        microsoft: UNLIMITED,
        imap: UNLIMITED,
        cloudflare: UNLIMITED,
        aiinbx: envInt(env.AIINBX_OUTREACH_MAILBOXES, 0, { min: 0 }),
      };
    },
  },
} satisfies Record<string, Plan>;

export interface SendUsage {
  plan: Pick<Plan, 'name' | 'price'>;
  sentToday: number;
  dailyLimit: number;
  sentThisMonth: number;
  monthlyLimit: number;
}

export interface SendPool {
  /** Counts `recipients` sent `at` against the pool, or returns the period whose limit they'd pass. */
  reserve(recipients: number, at: Date): Promise<'day' | 'month' | null>;
  /** Gives back `recipients` reserved `at` that were never sent. */
  release(recipients: number, at: Date): Promise<void>;
  usage(): Promise<SendUsage>;
}

/** Who holds a plan: a send pool, or a user outside any business (for their mailboxes). */
export type PlanHolder = PoolId | `user:${string}`;

/**
 * Decides which plan a holder is on; its plan's mailbox allowances are then enforced. Adding one
 * is an entry in `billingProviders`, picked by `BILLING_PROVIDER`.
 */
export interface BillingProvider {
  planOf(holder: PlanHolder): Plan;
}

const billingProviders: Record<string, BillingProvider> = {};

/** The configured billing provider, if any; a name nothing registered is a config error. */
const billing = (): BillingProvider | undefined => {
  const id = env.BILLING_PROVIDER;
  if (!id) return undefined;
  const provider = billingProviders[id];
  if (!provider) throw new Error(`Billing provider not registered: ${id}`);
  return provider;
};

/** The plan a pool or user is on: the billing provider's, or the free plan's limits without one. */
const planOf = (holder: PlanHolder): Plan => billing()?.planOf(holder) ?? SEND_PLANS.free;

type WithDb = <T>(run: (db: DB) => Promise<T>) => Promise<T>;

/** A pool's id: `business:<organization id>` or `mailbox:<connection id>`. */
export type PoolId = `${'business' | 'mailbox'}:${string}`;

const parsePool = (pool: PoolId) => {
  const at = pool.indexOf(':');
  const kind = pool.slice(0, at);
  if (kind !== 'business' && kind !== 'mailbox') throw new Error(`Not a pool id: ${pool}`);
  return { kind, id: pool.slice(at + 1) } as const;
};

/** A mailbox as the pools see it: whose it is decides whether its domain's business pays. */
export type PoolMailbox = { id: string; email: string; userId: string };

/** The pool a mailbox sends from: its business's if its owner is a member, else its own. */
const poolOf = async (db: Pick<DB, 'select'>, mailbox: PoolMailbox): Promise<PoolId> => {
  const [business] = await memberBusiness(db, mailbox);
  return business ? `business:${business.id}` : `mailbox:${mailbox.id}`;
};

/** The mailboxes drawing from `pool`: the one, or its business's members' on its domains. */
export const poolMailboxes = async (db: Pick<DB, 'select'>, pool: PoolId) => {
  const { kind, id } = parsePool(pool);
  if (kind === 'mailbox') return [id];
  const rows = await db
    .select({ id: connection.id })
    .from(connection)
    .where(
      exists(
        memberBusiness(db, {
          userId: connection.userId,
          email: connection.email,
          organizationId: id,
        }),
      ),
    );
  return rows.map((r) => r.id);
};

export class MailboxLimitError extends Error {
  constructor() {
    super('Your plan allows no more mailboxes of this kind');
  }
}

/**
 * Refuses another `providerId` mailbox at `email` for `userId` once their plan's allowance is
 * used: counted across the business when they are a member of the domain's business, else across
 * their own mailboxes. Call inside the transaction that inserts the mailbox: the lock it takes is
 * held until that commits, so two creates can't both take the last place. With no billing
 * provider no plan is paid for, so nothing is refused.
 */
export const assertMailboxAllowance = async (
  tx: Pick<DB, 'select' | 'execute'>,
  mailbox: { userId: string; email: string; providerId: MailProviderId },
  plan: ((holder: PlanHolder) => Plan) | undefined = billing() ? planOf : undefined,
) => {
  if (!plan) return;
  const [business] = await memberBusiness(tx, mailbox);
  const holder: PlanHolder = business ? `business:${business.id}` : `user:${mailbox.userId}`;
  const allowed = plan(holder).mailboxes[mailbox.providerId];
  if (allowed === UNLIMITED) return;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`mailboxes:${mailbox.providerId}:${holder}`}))`,
  );
  const [held] = await tx
    .select({ count: count() })
    .from(connection)
    .where(
      and(
        eq(connection.providerId, mailbox.providerId),
        business
          ? exists(
              memberBusiness(tx, {
                userId: connection.userId,
                email: connection.email,
                organizationId: business.id,
              }),
            )
          : eq(connection.userId, mailbox.userId),
      ),
    );
  if ((held?.count ?? 0) >= allowed) throw new MailboxLimitError();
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

/** Send counts are kept this many days by default; `SEND_USAGE_RETENTION_DAYS` overrides it. */
const RETENTION_DAYS = 62;

/**
 * Deletes send counts older than the retention, for every pool, including pools that stopped
 * sending. Never less than 31 days, since limits and the usage report read the whole month.
 */
export const sweepSendUsage = async (
  db: Pick<DB, 'delete'>,
  days = env.SEND_USAGE_RETENTION_DAYS,
) => {
  const keep = Math.max(envInt(days, RETENTION_DAYS), 31);
  const cutoff = dayOf(new Date(Date.now() - keep * 86_400_000));
  const [usage, senders] = await Promise.all([
    db.delete(sendUsage).where(lt(sendUsage.day, cutoff)).returning({ day: sendUsage.day }),
    db
      .delete(sendUsageSender)
      .where(lt(sendUsageSender.day, cutoff))
      .returning({ day: sendUsageSender.day }),
  ]);
  if (usage.length || senders.length)
    console.info('[usage] swept', { cutoff, usage: usage.length, senders: senders.length });
};

/**
 * The Postgres pool for `mailbox`. Reserving takes a lock on the pool for its transaction, so
 * mailboxes of one business sending at once can't pass its limit together. `onChange` hears of
 * each count or refund, after it is saved. `guard` runs inside the reserving transaction, before
 * anything is counted, and refuses the send by throwing; what it reads is as of that transaction.
 */
export const postgresSendPool = (
  withDb: WithDb,
  mailbox: PoolMailbox,
  {
    plan = planOf,
    onChange,
    guard,
  }: {
    plan?: (pool: PoolId) => Plan;
    onChange?: (pool: PoolId) => void;
    guard?: (tx: Pick<DB, 'select'>) => Promise<void>;
  } = {},
): SendPool => {
  // Told after the change is saved; a listener that throws must not fail the send.
  const changed = (pool: PoolId) => {
    try {
      onChange?.(pool);
    } catch (error) {
      logError('usage onChange', error, undefined, { level: 'warn' });
    }
  };
  return {
    reserve: async (recipients, at) => {
      const day = dayOf(at);
      const counted = await withDb((db) =>
        db.transaction(async (tx) => {
          const pool = await poolOf(tx, mailbox);
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${pool}))`);
          await guard?.(tx);
          const sent = await used(tx, pool, day);
          const limits = plan(pool);
          if (sent.today + recipients > limits.daily) return 'day' as const;
          if (sent.month + recipients > limits.monthly) return 'month' as const;
          await tx
            .insert(sendUsage)
            .values({ poolId: pool, day, sent: recipients })
            .onConflictDoUpdate({
              target: [sendUsage.poolId, sendUsage.day],
              set: { sent: sql`${sendUsage.sent} + ${recipients}` },
            });
          await tx
            .insert(sendUsageSender)
            .values({ poolId: pool, day, mailboxId: mailbox.id, count: recipients })
            .onConflictDoUpdate({
              target: [sendUsageSender.poolId, sendUsageSender.day, sendUsageSender.mailboxId],
              set: { count: sql`${sendUsageSender.count} + ${recipients}` },
            });
          // Only this month's days count.
          const monthStart = day.slice(0, 8) + '01';
          await tx
            .delete(sendUsage)
            .where(and(eq(sendUsage.poolId, pool), lt(sendUsage.day, monthStart)));
          await tx
            .delete(sendUsageSender)
            .where(and(eq(sendUsageSender.poolId, pool), lt(sendUsageSender.day, monthStart)));
          // One line per send: the trail of what each pool used.
          console.info('[usage] send counted', {
            pool,
            recipients,
            today: sent.today + recipients,
          });
          return pool;
        }),
      );
      if (counted === 'day' || counted === 'month') return counted;
      changed(counted);
      return null;
    },
    release: async (recipients, at) => {
      if (!recipients) return;
      const day = dayOf(at);
      const pool = await withDb((db) =>
        db.transaction(async (tx) => {
          const pool = await poolOf(tx, mailbox);
          await tx
            .update(sendUsage)
            .set({ sent: sql`greatest(${sendUsage.sent} - ${recipients}, 0)` })
            .where(and(eq(sendUsage.poolId, pool), eq(sendUsage.day, day)));
          await tx
            .update(sendUsageSender)
            .set({ count: sql`greatest(${sendUsageSender.count} - ${recipients}, 0)` })
            .where(
              and(
                eq(sendUsageSender.poolId, pool),
                eq(sendUsageSender.day, day),
                eq(sendUsageSender.mailboxId, mailbox.id),
              ),
            );
          return pool;
        }),
      );
      console.info('[usage] send refunded', { pool, recipients });
      changed(pool);
    },
    usage: () =>
      withDb(async (db) => {
        const pool = await poolOf(db, mailbox);
        const sent = await used(db, pool, today());
        const limits = plan(pool);
        return {
          plan: { name: limits.name, price: limits.price },
          sentToday: sent.today,
          dailyLimit: limits.daily,
          sentThisMonth: sent.month,
          monthlyLimit: limits.monthly,
        };
      }),
  };
};

/**
 * This month so far for an admin: the pool's plan, what it sent each day (send_usage, the count
 * limits use), and each sending mailbox's share (send_usage_sender) with its address if it still
 * exists.
 */
export const poolReport = async (
  db: Pick<DB, 'select'>,
  pool: PoolId,
  plan: (holder: PlanHolder) => Plan = planOf,
) => {
  const day = today();
  const monthStart = day.slice(0, 8) + '01';
  const [days, senders] = await Promise.all([
    db
      .select({ day: sendUsage.day, sent: sendUsage.sent })
      .from(sendUsage)
      .where(and(eq(sendUsage.poolId, pool), gte(sendUsage.day, monthStart)))
      .orderBy(asc(sendUsage.day)),
    db
      .select({
        mailboxId: sendUsageSender.mailboxId,
        email: connection.email,
        name: connection.name,
        userId: connection.userId,
        today: sql<number>`coalesce(sum(case when ${sendUsageSender.day} = ${day} then ${sendUsageSender.count} end), 0)::int`,
        month: sql<number>`sum(${sendUsageSender.count})::int`,
      })
      .from(sendUsageSender)
      .leftJoin(connection, eq(connection.id, sendUsageSender.mailboxId))
      .where(and(eq(sendUsageSender.poolId, pool), gte(sendUsageSender.day, monthStart)))
      .groupBy(sendUsageSender.mailboxId, connection.email, connection.name, connection.userId)
      .orderBy(sql`sum(${sendUsageSender.count}) desc`),
  ]);
  const { name, daily, monthly } = plan(pool);
  return { day, plan: { name, daily, monthly }, days, senders };
};
