/**
 * Sending usage. Every mailbox in a business draws from one pool, the business's; a mailbox
 * outside any business is its own pool. A pool's plan sets its limits. Drivers see only the
 * SendPool interface, so a central billing service can own the pool later.
 */
import {
  connection,
  hostedDeliveryEvent,
  hostedMailbox,
  member,
  organization,
  sendUsage,
  sendUsageSender,
} from '../../db/schema';
import { accountPlaces, allowanceOf, planCatalog, UNLIMITED, type Plan } from './plans';
import { and, asc, count, eq, exists, gte, isNotNull, lt, sql } from 'drizzle-orm';
import type { MailProviderId } from '../mail-providers/ids';
import { billingManagementProvider } from '../billing';
import { MAIL_TYPES } from '../mail-types';
import { memberBusiness } from '../teams';
import type { Person } from '../zitadel';
import { logError } from '../log-error';
import { envInt } from '../env-values';
import type { DB } from '../../db';
import { env } from '../../env';

export { planCatalog, UNLIMITED, type Plan, type PlanCatalog } from './plans';

export interface SendUsage {
  plan: Pick<Plan, 'id' | 'price'>;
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

/** Who holds a plan: a business, or a user outside any business (for all their mailboxes). */
export type PlanHolder = `business:${string}` | `user:${string}`;

/** What billing is told about: recipients sent, and AI workflow runs. */
export type Usage = 'sends' | 'aiRuns';

/**
 * Decides which plan a holder is on; its plan's mailbox allowances are then enforced. Adding one
 * is an entry in `billingProviders`, picked by `BILLING_PROVIDER`.
 */
export interface BillingProvider {
  planOf(db: Pick<DB, 'select'>, holder: PlanHolder): Promise<Plan>;
  /** Records `amount` of `usage` by the holder; `key` names it, so a repeat counts once. */
  used(
    db: Pick<DB, 'select'>,
    holder: PlanHolder,
    usage: Usage,
    amount: number,
    key: string,
  ): Promise<void>;
  /**
   * The plans the holder has; throws when that isn't certain, also where planOf falls back to the
   * default. `renews` is false once a plan only runs out, undefined if not known.
   */
  held(db: Pick<DB, 'select'>, holder: PlanHolder): Promise<HeldPlan[]>;
  /** Whether `person` may cancel the holder's plans now. */
  canCancel(db: Pick<DB, 'select'>, holder: PlanHolder, person: Person | null): Promise<boolean>;
  /**
   * Stops `planId` renewing at the end of its paid period, asked by `person`. False when it goes on
   * renewing because they may not cancel it; a plan not held has nothing to renew.
   */
  cancel(
    db: Pick<DB, 'select'>,
    holder: PlanHolder,
    planId: string,
    person: Person | null,
  ): Promise<boolean>;
}
type HeldPlan = { id: string; active: boolean; renews: boolean | undefined };

const billingProviders: Record<string, BillingProvider> = {
  'billing-management': billingManagementProvider(env),
};

// Read at startup: a BILLING_PROVIDER nothing registered fails the deploy, not the first send.
export const billing = env.BILLING_PROVIDER ? billingProviders[env.BILLING_PROVIDER] : undefined;
if (env.BILLING_PROVIDER && !billing)
  throw new Error(`Billing provider not registered: ${env.BILLING_PROVIDER}`);

/** Decides a holder's plan, read through `db`. */
type PlanOf = (
  db: Pick<DB, 'select' | 'selectDistinct'>,
  holder: PlanHolder,
) => Plan | Promise<Plan>;

/** Splits a `kind:id` pool or holder id, refusing a kind outside `kinds`. */
const parseId = <K extends string>(value: `${K}:${string}`, kinds: readonly K[]) => {
  const at = value.indexOf(':');
  const kind = value.slice(0, at) as K;
  if (!kinds.includes(kind)) throw new Error(`Not a ${kinds.join(' or ')} id: ${value}`);
  return { kind, id: value.slice(at + 1) };
};

/** The connections of `organizationId`'s members on its domains. */
const inBusiness = (db: Pick<DB, 'select'>, organizationId: string) =>
  exists(
    memberBusiness(db, { userId: connection.userId, email: connection.email, organizationId }),
  );

/** The connections a holder's plan covers: its business's members', or the user's own. */
const heldBy = (db: Pick<DB, 'select'>, holder: PlanHolder) => {
  const { kind, id } = parseId(holder, ['business', 'user']);
  return kind === 'business' ? inBusiness(db, id) : eq(connection.userId, id);
};

/** The holder of a mailbox's pool's plan: who pays for it, its business, else its owner. */
const holderOf = (pool: PoolId, mailbox: PoolMailbox): PlanHolder => {
  if (mailbox.payerId) return `business:${mailbox.payerId}`;
  const { kind, id } = parseId(pool, POOLS);
  return kind !== 'mailbox' ? `business:${id}` : `user:${mailbox.userId}`;
};

/**
 * With no billing provider, as the catalog's `withoutBilling` says: the default plan, or the
 * highest-ranked plan of the mail types whose provider the holder has a mailbox of.
 */
const unbilledPlanOf: PlanOf = async (db, holder) => {
  const fallback = planCatalog.defaultPlan();
  if (planCatalog.withoutBilling() === 'default') return fallback;
  const held = await db
    .selectDistinct({ providerId: connection.providerId })
    .from(connection)
    .where(heldBy(db, holder));
  return MAIL_TYPES.filter((type) => held.some((h) => h.providerId === type.provider))
    .map((type) => type.plan)
    .reduce((a, b) => (b.rank > a.rank ? b : a), fallback);
};

/** The plan a holder is on: the billing provider's, else the unbilled one. */
const planOf: PlanOf = (db, holder) => billing?.planOf(db, holder) ?? unbilledPlanOf(db, holder);

/** How much AI work a minute `holder`'s plan allows. */
export const aiPerMinuteOf = async (
  db: Pick<DB, 'select' | 'selectDistinct'>,
  holder: PlanHolder,
) => (await planOf(db, holder)).aiPerMinute;

/** Whether `holder`'s plan runs the AI mail workflows; with no billing provider nothing is refused. */
export const aiWorkflowsOf = async (db: Pick<DB, 'select'>, holder: PlanHolder) =>
  !billing || (await billing.planOf(db, holder)).aiWorkflows;

type WithDb = <T>(run: (db: DB) => Promise<T>) => Promise<T>;

/** Tells billing about usage that already happened; never fails the work it describes. */
export const recordUsage = async (
  withDb: WithDb,
  holderOf: (db: DB) => PlanHolder | Promise<PlanHolder>,
  usage: Usage,
  amount: number,
  key: string,
) => {
  if (!billing || !amount) return;
  try {
    await withDb(async (db) => billing.used(db, await holderOf(db), usage, amount, key));
  } catch (error) {
    logError('usage billing record', error, undefined, { level: 'warn' });
  }
};

/** Tells billing what `mailbox` sent. */
export const recordSent = (withDb: WithDb, mailbox: PoolMailbox, recipients: number, key: string) =>
  recordUsage(
    withDb,
    async (db) => holderOf(await poolOf(db, mailbox), mailbox),
    'sends',
    recipients,
    key,
  );

/**
 * A pool's id: `business:<organization id>`, `mailbox:<connection id>`, or, for the marketing email
 * of mailboxes a business's people connected themselves, `marketing:<organization id>`.
 */
const POOLS = ['business', 'mailbox', 'marketing'] as const;
export type PoolId = `${(typeof POOLS)[number]}:${string}`;

/** A mailbox as the pools see it: whose it is decides whether its domain's business pays. */
export type PoolMailbox = {
  id: string;
  email: string;
  userId: string;
  /** Its provider, for the provider's own limits (send-plans.json `mailboxLimits`). */
  providerId?: MailProviderId;
  /** The business paying for a linked account, which draws from a pool of its own. */
  payerId?: string | null;
  /** The business a connected mailbox sends marketing email for: that has a pool of its own. */
  marketingFor?: string;
};

/** The pool a mailbox sends from: its business's if its owner is a member, else its own. */
const poolOf = async (db: Pick<DB, 'select'>, mailbox: PoolMailbox): Promise<PoolId> => {
  if (mailbox.payerId) return `mailbox:${mailbox.id}`;
  if (mailbox.marketingFor) return `marketing:${mailbox.marketingFor}`;
  const [business] = await memberBusiness(db, mailbox);
  return business ? `business:${business.id}` : `mailbox:${mailbox.id}`;
};

/** How many addresses `mailbox` may have on its holder's plan, its main one included. */
export const addressesAllowed = async (db: DB, mailbox: PoolMailbox) =>
  (await planOf(db, holderOf(await poolOf(db, mailbox), mailbox))).addresses;

/**
 * The mailboxes drawing from `pool`: the one, its business's members' on its domains, or, for
 * marketing email, those that sent some this month.
 */
export const poolMailboxes = async (db: Pick<DB, 'select' | 'selectDistinct'>, pool: PoolId) => {
  const { kind, id } = parseId(pool, POOLS);
  if (kind === 'mailbox') return [id];
  if (kind === 'marketing') {
    const senders = await db
      .selectDistinct({ id: sendUsageSender.mailboxId })
      .from(sendUsageSender)
      .where(and(eq(sendUsageSender.poolId, pool), gte(sendUsageSender.day, monthStart(today()))));
    return senders.map((r) => r.id);
  }
  const rows = await db.select({ id: connection.id }).from(connection).where(inBusiness(db, id));
  return rows.map((r) => r.id);
};

/**
 * How many `providerId` accounts `payerId` pays for, and how many of those are still linked. One
 * whose link ended takes no place, but its person can sign in to it again.
 */
export const linkedAccounts = async (
  db: Pick<DB, 'select'>,
  payerId: string,
  providerId: MailProviderId,
) => {
  const [counted] = await db
    .select({ held: count(), linked: count(hostedMailbox.linkedId) })
    .from(hostedMailbox)
    .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
    .where(and(eq(connection.providerId, providerId), eq(hostedMailbox.payerId, payerId)));
  return counted ?? { held: 0, linked: 0 };
};

/**
 * Keeps the business, and `userId` in it if given, until the transaction ends; false once they left.
 * First of a transaction's locks, before lockMailboxes and the mailbox's connection: taking someone
 * out of a business locks it first too, so neither ever waits on the other in a circle.
 */
export const lockPayer = async (tx: Pick<DB, 'select'>, payerId: string, userId?: string) => {
  await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, payerId))
    .for('key share');
  if (!userId) return true;
  const kept = await tx
    .select({ id: member.id })
    .from(member)
    .where(and(eq(member.organizationId, payerId), eq(member.userId, userId)))
    .for('share');
  return kept.length > 0;
};

/** Held until the transaction ends: `holder`'s `providerId` mailboxes are added and counted in turn. */
export const lockMailboxes = (
  tx: Pick<DB, 'execute'>,
  providerId: MailProviderId,
  holder: PlanHolder,
) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`mailboxes:${providerId}:${holder}`}))`);

export class MailboxLimitError extends Error {
  constructor() {
    super('Your plan allows no more mailboxes of this kind');
  }
}

/**
 * Refuses another `providerId` mailbox at `email` for `userId` once their plan's allowance is
 * used: counted across the business when they are a member of the domain's business, else across
 * their own mailboxes; a linked account counts against the business paying for it, and is refused
 * once `userId` left that, but not for its place while it is still linked. Call inside the
 * transaction that inserts the mailbox, before it changes anything: the lock it takes is held until
 * that commits, so two creates can't both take the last place. With no billing provider no plan is
 * paid for, so no allowance is.
 */
export const assertMailboxAllowance = async (
  tx: Pick<DB, 'select' | 'execute'>,
  mailbox: { userId: string; email: string; providerId: MailProviderId; payerId?: string },
  plan?: (holder: PlanHolder) => Plan | Promise<Plan>,
) => {
  const planFor = plan ?? (billing && ((holder: PlanHolder) => billing.planOf(tx, holder)));
  const [business] = mailbox.payerId
    ? [{ id: mailbox.payerId }]
    : await memberBusiness(tx, mailbox);
  const holder: PlanHolder = business ? `business:${business.id}` : `user:${mailbox.userId}`;
  // Billing answers before anything is locked. Unbilled plans come from the mailboxes held, so
  // limiting mailboxes by them would be circular.
  const allowed = planFor ? allowanceOf(await planFor(holder), mailbox.providerId) : UNLIMITED;
  // Kept until this commits, so leaving the business waits and then finds the account.
  if (mailbox.payerId && !(await lockPayer(tx, mailbox.payerId, mailbox.userId)))
    throw new MailboxLimitError();
  if (allowed === UNLIMITED) return;
  await lockMailboxes(tx, mailbox.providerId, holder);
  if (mailbox.payerId) {
    const [linked] = await tx
      .select({ id: connection.id })
      .from(hostedMailbox)
      .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
      .where(
        and(
          eq(connection.userId, mailbox.userId),
          eq(connection.email, mailbox.email),
          eq(connection.providerId, mailbox.providerId),
          eq(hostedMailbox.payerId, mailbox.payerId),
          isNotNull(hostedMailbox.linkedId),
        ),
      );
    if (linked) return;
  }
  const [held] = mailbox.payerId
    ? [{ count: (await linkedAccounts(tx, mailbox.payerId, mailbox.providerId)).linked }]
    : await tx
        .select({ count: count() })
        .from(connection)
        .where(and(eq(connection.providerId, mailbox.providerId), heldBy(tx, holder)));
  if ((held?.count ?? 0) >= allowed) throw new MailboxLimitError();
};

const used = async (db: Pick<DB, 'select'>, pool: string, day: string) => {
  const [row] = await db
    .select({
      today: sql<number>`coalesce(sum(case when ${sendUsage.day} = ${day} then ${sendUsage.sent} end), 0)::int`,
      month: sql<number>`coalesce(sum(${sendUsage.sent}), 0)::int`,
    })
    .from(sendUsage)
    .where(and(eq(sendUsage.poolId, pool), gte(sendUsage.day, monthStart(day))));
  return { today: row?.today ?? 0, month: row?.month ?? 0 };
};

/** What one mailbox sent from `pool`, for its provider's own limits. */
const usedBy = async (db: Pick<DB, 'select'>, pool: string, mailboxId: string, day: string) => {
  const [row] = await db
    .select({
      today: sql<number>`coalesce(sum(case when ${sendUsageSender.day} = ${day} then ${sendUsageSender.count} end), 0)::int`,
      month: sql<number>`coalesce(sum(${sendUsageSender.count}), 0)::int`,
    })
    .from(sendUsageSender)
    .where(
      and(
        eq(sendUsageSender.poolId, pool),
        eq(sendUsageSender.mailboxId, mailboxId),
        gte(sendUsageSender.day, monthStart(day)),
      ),
    );
  return { today: row?.today ?? 0, month: row?.month ?? 0 };
};

/** The period whose limit `recipients` more would pass, or null. */
const passing = (
  sent: { today: number; month: number },
  recipients: number,
  limits: { daily: number; monthly: number },
) => {
  if (sent.today + recipients > limits.daily) return 'day' as const;
  return sent.month + recipients > limits.monthly ? ('month' as const) : null;
};

const mailboxLimitsOf = ({ providerId }: Pick<PoolMailbox, 'providerId'>) =>
  providerId && planCatalog.mailboxLimits(providerId);

/** Whether `plan` covers mailboxes of `providerId`; with no billing provider all are. */
const covers = (plan: Plan, providerId: MailProviderId) =>
  !billing || allowanceOf(plan, providerId) !== 0;

/**
 * The limits of a mailbox's pool: its plan's. A linked account's pool holds it alone, so there
 * the provider's own limits are the pool's, while the plan still pays for it. Marketing email from
 * connected mailboxes has the same limits on every plan.
 */
const limitsOf = async (
  db: Pick<DB, 'select' | 'selectDistinct'>,
  pool: PoolId,
  mailbox: PoolMailbox,
  planFor: PlanOf,
) => {
  const plan = await planFor(db, holderOf(pool, mailbox));
  if (mailbox.marketingFor) {
    const { daily, monthly } = planCatalog.connectedMarketing();
    return { ...plan, daily, monthly };
  }
  const own = mailboxLimitsOf(mailbox);
  return mailbox.payerId && mailbox.providerId && own && covers(plan, mailbox.providerId)
    ? { ...plan, daily: own.daily, monthly: own.monthly }
    : plan;
};

/** The pool a linked account's received mail is counted in, beside its sends. */
const receivedPool = (mailboxId: string) => `received:${mailboxId}`;

/** Emails a linked account received this month. */
export const receivedThisMonth = async (db: Pick<DB, 'select'>, mailboxId: string) =>
  (await used(db, receivedPool(mailboxId), today())).month;

/**
 * Counts one email a linked account received; false once it is past what its plan pays for: over
 * the provider's `received` limit, with nobody paying, or on a plan that no longer covers it.
 * Receiving can't be refused, so the caller ends the link.
 */
export const countReceived = async (
  db: DB,
  {
    id,
    payerId,
    providerId,
    eventId,
  }: { id: string; payerId: string | null; providerId: MailProviderId; eventId: string },
) => {
  // The event id and the count commit together: a redelivery finds both or neither.
  await db.transaction(async (tx) => {
    const [fresh] = await tx
      .insert(hostedDeliveryEvent)
      .values({ eventId, createdAt: new Date() })
      .onConflictDoNothing()
      .returning({ eventId: hostedDeliveryEvent.eventId });
    if (!fresh) return;
    await tx
      .insert(sendUsage)
      .values({ poolId: receivedPool(id), day: today(), sent: 1 })
      .onConflictDoUpdate({
        target: [sendUsage.poolId, sendUsage.day],
        set: { sent: sql`${sendUsage.sent} + 1` },
      });
  });
  if (!payerId) return false;
  const limit = planCatalog.mailboxLimits(providerId)?.received ?? Infinity;
  if ((await receivedThisMonth(db, id)) > limit) return false;
  return !billing || covers(await billing.planOf(db, `business:${payerId}`), providerId);
};

/**
 * Whether `payerId`'s plan covers linked `providerId` accounts and has room for one more, and the
 * cheapest plan that covers one.
 */
export const linkedCover = async (
  db: Pick<DB, 'select'>,
  payerId: string,
  providerId: MailProviderId,
) => {
  const [offer] = Object.entries(planCatalog.plans())
    .filter(([, plan]) => allowanceOf(plan, providerId) !== 0)
    .sort(([, a], [, b]) => a.price.amount - b.price.amount);
  if (!offer) throw new Error(`No plan covers ${providerId} mailboxes`);
  const [id, { price }] = offer;
  const holder = `business:${payerId}` as const;
  const current = await billing?.planOf(db, holder);
  const allowed = current ? allowanceOf(current, providerId) : UNLIMITED;
  const plans = planCatalog.plans();
  // Not asked when nothing covers them, as for a company billing doesn't know yet.
  const covering = ((allowed && (await billing?.held(db, holder))) || []).filter(
    ({ id, active }) =>
      active && Object.hasOwn(plans, id) && accountPlaces(plans[id]!, providerId) > 0,
  );
  // Only while no other plan covers the accounts too.
  const addOn = covering.every(({ id }) => plans[id]!.addOnFor) ? covering[0] : undefined;
  const { linked } = await linkedAccounts(db, payerId, providerId);
  return {
    plan: { id, price },
    billed: !!billing,
    covered: allowed !== 0,
    /** The plan paying for the accounts and nothing else, which stops with the last of them. */
    addOn: addOn && { id: addOn.id, price: plans[addOn.id]!.price },
    /** Covered only until the paid period of a canceled add-on is over. */
    ending: addOn?.renews === false,
    full: allowed !== 0 && allowed !== UNLIMITED && linked >= allowed,
  };
};

const dayOf = (at: Date) => at.toISOString().slice(0, 10);
const today = () => dayOf(new Date());
const monthStart = (day: string) => day.slice(0, 8) + '01';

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
    plan?: PlanOf;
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
          const limits = await limitsOf(tx, pool, mailbox, plan);
          const own = mailboxLimitsOf(mailbox);
          const sent = await used(tx, pool, day);
          const refused =
            passing(sent, recipients, limits) ??
            (own && passing(await usedBy(tx, pool, mailbox.id, day), recipients, own));
          if (refused) return refused;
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
        const limits = await limitsOf(db, pool, mailbox, plan);
        // Each period shows the limit the mailbox reaches first: its pool's, or its own.
        const own = mailboxLimitsOf(mailbox);
        const mine = own && (await usedBy(db, pool, mailbox.id, today()));
        const ownDay = own && mine && own.daily - mine.today < limits.daily - sent.today;
        const ownMonth = own && mine && own.monthly - mine.month < limits.monthly - sent.month;
        return {
          plan: { id: limits.id, price: limits.price },
          sentToday: ownDay ? mine.today : sent.today,
          dailyLimit: ownDay ? own.daily : limits.daily,
          sentThisMonth: ownMonth ? mine.month : sent.month,
          monthlyLimit: ownMonth ? own.monthly : limits.monthly,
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
  db: Pick<DB, 'select' | 'selectDistinct'>,
  pool: `business:${string}`,
  plan: PlanOf = planOf,
) => {
  const day = today();
  const [days, senders] = await Promise.all([
    db
      .select({ day: sendUsage.day, sent: sendUsage.sent })
      .from(sendUsage)
      .where(and(eq(sendUsage.poolId, pool), gte(sendUsage.day, monthStart(day))))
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
      .where(and(eq(sendUsageSender.poolId, pool), gte(sendUsageSender.day, monthStart(day))))
      .groupBy(sendUsageSender.mailboxId, connection.email, connection.name, connection.userId)
      .orderBy(sql`sum(${sendUsageSender.count}) desc`),
  ]);
  const { id, daily, monthly } = await plan(db, pool);
  return { day, plan: { id, daily, monthly }, days, senders };
};
