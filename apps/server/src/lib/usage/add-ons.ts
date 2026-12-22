/**
 * Paid add-ons: plans sold only for one provider's accounts (send-plans.json `addOnFor`). One stops
 * renewing once its business pays for no such account, or holds another plan that covers them. An
 * add-on that may have to stop is noted in `add_on_state` first, so a cancel that fails is tried
 * again when an owner opens the app after signing in anew (billing takes only a fresh sign-in), and
 * the daily job tells the owners.
 */
import {
  billing,
  linkedAccounts,
  lockMailboxes,
  lockPayer,
  receivedThisMonth,
  type BillingProvider,
  type PlanHolder,
} from '.';
import {
  addOnState,
  connection,
  hostedMailbox,
  member,
  user,
  zitadelOrganization,
} from '../../db/schema';
import { and, eq, gt, inArray, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import type { MailProviderId } from '../mail-providers/ids';
import { accountPlaces, planCatalog } from './plans';
import { personOf, type Person } from '../zitadel';
import { ReasonError } from '../error-reasons';
import { logError } from '../log-error';
import { resend } from '../services';
import type { DB } from '../../db';
import { brand } from '../brand';
import { env } from '../../env';

/** The accounts of one provider a business pays for. */
type Paid = { payerId: string; providerId: MailProviderId };

const holderOf = (payerId: string): PlanHolder => `business:${payerId}`;

const addOnsFor = (providerId: MailProviderId) =>
  Object.entries(planCatalog.plans()).flatMap(([id, plan]) =>
    plan.addOnFor === providerId ? [id] : [],
  );

const stateOf = (payerId: string, plans: string[]) =>
  and(eq(addOnState.organizationId, payerId), inArray(addOnState.planId, plans));

/** Notes that the add-ons for these accounts may have to stop, before anything makes it so. */
export const markAddOns = async (
  db: Pick<DB, 'transaction'>,
  { payerId, providerId }: Paid,
  provider = billing,
) => {
  const plans = addOnsFor(providerId);
  if (!provider || !plans.length) return;
  await db.transaction(async (tx) => {
    await lockPayer(tx, payerId);
    await tx
      .insert(addOnState)
      .values(plans.map((planId) => ({ organizationId: payerId, planId, unusedAt: new Date() })))
      .onConflictDoUpdate({
        target: [addOnState.organizationId, addOnState.planId],
        set: { unusedAt: sql`coalesce(${addOnState.unusedAt}, excluded.unused_at)` },
      });
  });
};

/** An account was linked, so its add-ons are in use. */
export const clearAddOns = (db: Pick<DB, 'delete'>, { payerId, providerId }: Paid) =>
  db.delete(addOnState).where(stateOf(payerId, addOnsFor(providerId)));

/** How long an unused add-on may wait at most for accounts that are started but never linked. */
const LINKING_LIMIT = sql.raw("interval '7 days'");

/**
 * Someone is linking an account, which can take `hours`: its add-ons aren't canceled meanwhile. One
 * nothing uses waits no longer than LINKING_LIMIT in all, however often linking is started.
 */
export const linkingAddOns = async (
  db: Pick<DB, 'transaction'>,
  { payerId, providerId, hours }: Paid & { hours: number },
) => {
  const plans = addOnsFor(providerId);
  if (!plans.length) return;
  const linkingUntil = new Date(Date.now() + hours * 3_600_000);
  await db.transaction(async (tx) => {
    await lockPayer(tx, payerId);
    await tx
      .insert(addOnState)
      .values(plans.map((planId) => ({ organizationId: payerId, planId, linkingUntil })))
      .onConflictDoUpdate({
        target: [addOnState.organizationId, addOnState.planId],
        // `least` skips a null: with nothing unused yet, there is no wait to limit.
        set: {
          linkingUntil: sql`least(excluded.linking_until, ${addOnState.unusedAt} + ${LINKING_LIMIT})`,
        },
      });
  });
};

/** The company bought `planId`: a cancel that waited for the one it had before must not end this one. */
export const boughtPlan = (
  db: Pick<DB, 'select' | 'delete'>,
  zitadelOrgId: string,
  planId: string,
) =>
  db
    .delete(addOnState)
    .where(
      and(
        eq(addOnState.planId, planId),
        inArray(
          addOnState.organizationId,
          db
            .select({ id: zitadelOrganization.organizationId })
            .from(zitadelOrganization)
            .where(eq(zitadelOrganization.zitadelOrgId, zitadelOrgId)),
        ),
      ),
    );

/** Stops `planId` renewing; false when it goes on, or may. */
const stop = async (
  provider: BillingProvider,
  db: DB,
  payerId: string,
  planId: string,
  person: Person | null,
) => {
  try {
    return await provider.cancel(db, holderOf(payerId), planId, person);
  } catch (error) {
    logError('add-on cancel', error, undefined, { id: payerId });
  }
  // The cancel may have gone through though its answer was lost.
  try {
    const held = (await provider.held(db, holderOf(payerId))).find((plan) => plan.id === planId);
    return !held || held.renews === false;
  } catch {
    return false;
  }
};

/** Counts the accounts, one being linked right now included, and unmarks add-ons that are in use. */
const countAccounts = (db: DB, { payerId, providerId }: Paid) =>
  db.transaction(async (tx) => {
    await lockMailboxes(tx, providerId, holderOf(payerId));
    const counted = await linkedAccounts(tx, payerId, providerId);
    // Under the lock, so it can't undo the mark of a removal that counts after this one.
    if (counted.linked)
      await tx
        .update(addOnState)
        .set({ unusedAt: null, notifiedAt: null })
        .where(stateOf(payerId, addOnsFor(providerId)));
    return counted;
  });

/**
 * Stops renewing the add-ons for accounts that are gone, asked by `person`, once the business pays
 * for no other and nobody is linking one. An account whose link ended still counts: its person can
 * sign in to it again. `last`: whoever leaves is the last who can cancel, so it is done whatever is
 * linked, and people whose accounts it still pays for are told. False when an add-on goes on renewing.
 */
export const endAddOns = async (
  db: DB,
  { person, last, ...paid }: Paid & { person: Person | null; last?: boolean },
  provider = billing,
) => {
  if (!provider) return true;
  const { payerId, providerId } = paid;
  const { held, linked } = await countAccounts(db, paid);
  if (held && !last) {
    // Again, for a mark cleared while this account was still linked: the others' links all ended.
    if (!linked) await markAddOns(db, paid, provider);
    return true;
  }
  const plans = addOnsFor(providerId);
  if (!last) {
    const linking = await db
      .select({ planId: addOnState.planId })
      .from(addOnState)
      .where(and(stateOf(payerId, plans), gt(addOnState.linkingUntil, new Date())));
    if (linking.length) {
      await markAddOns(db, paid, provider);
      return false;
    }
  }
  let ended = true;
  for (const planId of plans)
    if (await stop(provider, db, payerId, planId, person))
      await db.delete(addOnState).where(stateOf(payerId, [planId]));
    else ended = false;
  // Again, for a mark cleared while this account was still linked.
  if (!ended) await markAddOns(db, paid, provider);
  else if (held && !(await coveredAnyway(provider, db, paid, held))) await tellMembers(db, paid);
  return ended;
};

/** Whether a plan the business keeps pays for its `accounts` without an add-on. */
const coveredAnyway = async (
  provider: BillingProvider,
  db: DB,
  { payerId, providerId }: Paid,
  accounts: number,
) => {
  const plans = planCatalog.plans();
  // Unknown counts as not covered: a needless notice does less harm than none.
  const held = await provider.held(db, holderOf(payerId)).catch(() => []);
  return held.some(
    ({ id, active, renews }) =>
      active &&
      renews !== false &&
      Object.hasOwn(plans, id) &&
      !plans[id]!.addOnFor &&
      accountPlaces(plans[id]!, providerId) >= accounts,
  );
};

/**
 * What `userId` must cancel before deleting their account, as nobody else in the business could: an
 * add-on for `providerId` that renews, whatever is linked. Refuses if they can't, or if billing
 * doesn't say. Billing is asked only while the accounts are `offered`, or the business has one or an
 * add-on waiting to stop: nobody else's account depends on it.
 */
export const addOnsToEnd = async (
  db: DB,
  { userId, providerId, offered }: { userId: string; providerId: MailProviderId; offered: boolean },
  provider = billing,
) => {
  if (!provider) return [];
  const owned = await db
    .select({ payerId: member.organizationId })
    .from(member)
    .where(and(eq(member.userId, userId), eq(member.role, 'owner')));
  const others = await db
    .select({ payerId: member.organizationId })
    .from(member)
    .where(
      and(
        inArray(
          member.organizationId,
          owned.map(({ payerId }) => payerId),
        ),
        ne(member.userId, userId),
        eq(member.role, 'owner'),
      ),
    );
  const alone = owned.filter(({ payerId }) => !others.some((other) => other.payerId === payerId));
  if (!alone.length) return [];
  const person = await personOf(db, userId);
  const addOns = addOnsFor(providerId);
  const ends: (Paid & { person: Person | null; last: true })[] = [];
  for (const { payerId } of alone) {
    if (
      !offered &&
      !(await linkedAccounts(db, payerId, providerId)).held &&
      !(await db.$count(addOnState, stateOf(payerId, addOns)))
    )
      continue;
    let can: boolean;
    try {
      const holder = holderOf(payerId);
      const held = await provider.held(db, holder);
      if (!held.some(({ id, renews }) => addOns.includes(id) && renews !== false)) continue;
      can = await provider.canCancel(db, holder, person);
    } catch (cause) {
      throw new ReasonError('billingDown', { cause });
    }
    if (!can) throw new ReasonError('planStillRenews');
    ends.push({ payerId, providerId, person, last: true });
  }
  return ends;
};

/**
 * An owner opened the app: with a sign-in billing still takes, cancels their add-ons that wait to
 * stop, and those another plan they keep covers, which would charge twice for the same accounts.
 */
export const settleAddOns = async (db: DB, person: Person, provider = billing) => {
  if (!provider || person.role !== 'owner') return;
  const [business] = await db
    .select({ id: zitadelOrganization.organizationId })
    .from(zitadelOrganization)
    .where(eq(zitadelOrganization.zitadelOrgId, person.orgId));
  if (!business) return;
  const payerId = business.id;
  const plans = planCatalog.plans();
  const states = await db.select().from(addOnState).where(eq(addOnState.organizationId, payerId));
  for (const providerId of new Set(Object.values(plans).flatMap((plan) => plan.addOnFor ?? []))) {
    const { held: accounts } = await linkedAccounts(db, payerId, providerId);
    // Nothing paid for and nothing waiting: billing isn't asked each time the app opens.
    if (!accounts && !states.length) continue;
    const held = await provider.held(db, holderOf(payerId));
    for (const planId of addOnsFor(providerId)) {
      const own = held.find((plan) => plan.id === planId);
      if (!own || own.renews === false) {
        await db.delete(addOnState).where(stateOf(payerId, [planId]));
        continue;
      }
      const waits = states.some(
        (state) =>
          state.planId === planId &&
          state.unusedAt &&
          !(state.linkingUntil && state.linkingUntil.getTime() > Date.now()),
      );
      const covered = held.some(
        ({ id, active, renews }) =>
          id !== planId &&
          active &&
          renews === true &&
          Object.hasOwn(plans, id) &&
          accountPlaces(plans[id]!, providerId) >= accountPlaces(plans[planId]!, providerId),
      );
      if (!covered && (accounts || !waits)) continue;
      if (await stop(provider, db, payerId, planId, person))
        await db.delete(addOnState).where(stateOf(payerId, [planId]));
    }
  }
};

const send = async (to: string[], subject: string, lines: string[]) => {
  // Without a key `resend` only logs what it is given, addresses too.
  if (!env.RESEND_API_KEY) throw new Error('RESEND_API_KEY is not set');
  const sent = await resend().emails.send({
    from: `${brand.name} <${brand.mailFrom}>`,
    to,
    subject,
    text: [...lines, env.VITE_PUBLIC_APP_URL].join('\n\n'),
  });
  // Resend answers with an error instead of throwing.
  if (sent?.error) throw new Error(sent.error.message);
};

/** The accounts a business pays for, with whose they are. */
const accountsOf = (db: Pick<DB, 'select'>, { payerId, providerId }: Paid) =>
  db
    .select({
      id: connection.id,
      address: connection.email,
      email: user.email,
      linkedId: hostedMailbox.linkedId,
    })
    .from(hostedMailbox)
    .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
    .innerJoin(user, eq(user.id, connection.userId))
    .where(and(eq(connection.providerId, providerId), eq(hostedMailbox.payerId, payerId)));

/** Their accounts show the same in the app, so an email that fails is only logged. */
const tellMembers = async (db: DB, paid: Paid) => {
  const linked = (await accountsOf(db, paid)).filter((account) => account.linkedId);
  for (const { address, email } of linked)
    await send([email], `${address} disconnects when its plan ends`, [
      `Your business's plan for ${address} was canceled. The account keeps working in ${brand.name} until the paid period ends, then it disconnects.`,
      `The mail already in ${brand.name} stays, and nothing changes in the account itself.`,
    ]).catch((error) => logError('add-on member notice', error, undefined, { id: paid.payerId }));
};

const tellOwners = async (db: DB, paid: Paid, certain: boolean) => {
  const owners = await db
    .select({ email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(member.organizationId, paid.payerId), eq(member.role, 'owner')));
  if (!owners.length) throw new Error('No owner to tell');
  const renews = certain ? 'still renews' : 'may still renew';
  const lines: string[] = [];
  const limit = planCatalog.mailboxLimits(paid.providerId)?.received ?? Infinity;
  // One email goes to every owner, so it names who holds each account: nobody else can sign in to it.
  for (const { id, address, email } of await accountsOf(db, paid))
    lines.push(
      (await receivedThisMonth(db, id)) > limit
        ? `${address} is disconnected. It received more mail this month than the plan covers. ${email} can sign in to it again next month, or remove it, in Settings, Connections.`
        : `${address} is disconnected. ${email} can sign in to it again, or remove it, in Settings, Connections.`,
    );
  await send(
    owners.map((owner) => owner.email),
    `Your linked account plan ${renews}`,
    lines.length
      ? [
          `The monthly plan for linked accounts ${renews}, but none is connected.`,
          ...lines,
          'To stop the plan now, open the menu beside your name and choose Billing.',
        ]
      : [
          `No linked account uses your monthly plan any more, but it ${renews}. Only you can cancel it.`,
          `Sign out of ${brand.name} and sign in again, and we cancel it for you. Or open the menu beside your name and choose Billing.`,
        ],
  );
};

/** Daily: tells owners of an add-on nobody uses that still renews, once, trying again until it is sent. */
export const tellUnusedAddOns = async (db: DB, provider = billing) => {
  if (!provider) return;
  for (const { organizationId: payerId, planId, linkingUntil } of await db
    .select()
    .from(addOnState)
    .where(and(isNotNull(addOnState.unusedAt), isNull(addOnState.notifiedAt))))
    try {
      if (linkingUntil && linkingUntil.getTime() > Date.now()) continue;
      const providerId = planCatalog.plans()[planId]?.addOnFor;
      if (providerId && (await countAccounts(db, { payerId, providerId })).linked) continue;
      const plan = (await provider.held(db, holderOf(payerId))).find((p) => p.id === planId);
      if (!providerId || !plan || plan.renews === false) {
        await db.delete(addOnState).where(stateOf(payerId, [planId]));
        continue;
      }
      await tellOwners(db, { payerId, providerId }, plan.renews === true);
      await db
        .update(addOnState)
        .set({ notifiedAt: new Date() })
        .where(stateOf(payerId, [planId]));
    } catch (error) {
      logError('add-on owner notice', error, undefined, { id: payerId });
    }
};
