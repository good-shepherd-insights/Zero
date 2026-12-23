/** What happens to a leaver's business mailboxes: the business keeps them, mail and all. */
import {
  account,
  connection,
  handover,
  invitation,
  member,
  organizationDomain,
  user,
} from '../../db/schema';
import {
  businessDomains,
  businessMailboxes,
  holdMailboxes,
  lockBusinesses,
  memberBusiness,
} from '.';
import { assertRoleVisible, setRole, ZITADEL, zitadelConfig } from '../zitadel';
import { and, eq, exists, inArray, ne, notExists, or, sql } from 'drizzle-orm';
import { clearChatArchive, moveWithoutChats } from '../chat-attachments';
import { findMailProvider, mailProviders } from '../mail-providers';
import { removeMailboxesAndPlans } from '../remove-mailbox-plans';
import { withDb, withFreshDb } from '../server-utils';
import { profilesPassed } from '../mailbox-profile';
import { basePlansToEnd } from '../usage/add-ons';
import { ReasonError } from '../error-reasons';
import { logError } from '../log-error';
import type { DB } from '../../db';
import { env } from '../../env';

/** The mailboxes `userId` holds; in a transaction that moves or deletes them, `lock` keeps them so. */
const heldBy = (db: Pick<DB, 'select'>, userId: string, lock = false) => {
  const held = db.select().from(connection).where(eq(connection.userId, userId));
  return lock ? held.for('update') : held;
};

/** Those of them a business keeps. */
const mailboxesOf = async (
  db: Pick<DB, 'select'>,
  organizationId: string,
  userId: string,
  lock = false,
) =>
  businessMailboxes(
    await heldBy(db, userId, lock),
    await businessDomains(db, organizationId),
    findMailProvider,
  );

/**
 * The mailboxes `userId` uses but may not delete, as ids: their business holds them, and only its
 * owner and admins delete those.
 */
export const mailboxesKeptByBusiness = async (db: DB, userId: string) =>
  (
    await db
      .select({ id: connection.id, providerId: connection.providerId })
      .from(connection)
      .where(
        and(
          eq(connection.userId, userId),
          exists(memberBusiness(db, { userId, email: connection.email, roles: ['member'] })),
        ),
      )
  )
    .filter((c) => findMailProvider(c.providerId)?.capabilities.heldByBusiness)
    .map((c) => c.id);

/** Whether `adminId` could take `theirs`: a person holds an address once, whoever provides it. */
const canTake = async (db: Pick<DB, 'query'>, adminId: string, theirs: { email: string }[]) =>
  !(await db.query.connection.findFirst({
    columns: { id: true },
    where: and(
      eq(connection.userId, adminId),
      inArray(
        connection.email,
        theirs.map((c) => c.email),
      ),
    ),
  }));

/**
 * Moves every mailbox `userId` holds on the business's domains to `adminId`, held there for the
 * next person invited to its address. Safe to retry. `handoverId` names the leaving. `leave` takes
 * them out of the business in the same transaction, so no one hands them another mailbox after it.
 * False, with nothing moved, if `leave` says so, `adminId` no longer runs the business, or they got
 * another mailbox meanwhile.
 */
export const handOverMailboxes = async (
  db: DB,
  input: { organizationId: string; userId: string; adminId: string; handoverId: string },
  leave?: (tx: Pick<DB, 'delete' | 'select'>) => Promise<boolean>,
) => {
  const { organizationId, userId, adminId, handoverId } = input;
  // In a transaction, as withFreshDb's.
  const connectionIds = await db.transaction(async (tx) => {
    const theirs = await mailboxesOf(tx, organizationId, userId);
    if (theirs.length && !(await canTake(tx, adminId, theirs)))
      throw new ReasonError('heirHasAddress');
    return theirs.map((c) => c.id);
  });
  // Their chats stay theirs, out of reach of whoever gets the mailbox next.
  let passed: string[] = [];
  const moved = await moveWithoutChats({ connectionIds, userId, name: handoverId }, () =>
    db.transaction(async (tx) => {
      await lockBusinesses(tx, [organizationId]);
      const [heir] = await tx
        .select({ id: member.id })
        .from(member)
        .where(
          and(
            eq(member.organizationId, organizationId),
            eq(member.userId, adminId),
            inArray(member.role, ['owner', 'admin']),
          ),
        )
        .for('update');
      if (!heir) return false;
      // Only what is still theirs: another admin may have taken it since. One they got since has
      // chats not archived yet, and would leave with them.
      const still = await mailboxesOf(tx, organizationId, userId, true);
      if (still.some((c) => !connectionIds.includes(c.id))) return false;
      if (leave && !(await leave(tx))) return false;
      passed = still.map((c) => c.id);
      // Each through the provider that hosts it.
      for (const providerId of new Set(still.map((c) => c.providerId)))
        await holdMailboxes(tx, findMailProvider(providerId), {
          ids: still.filter((c) => c.providerId === providerId).map((c) => c.id),
          organizationId,
          removedUserId: userId,
          adminId,
        });
      // Their default mailbox, if it moved; some routes look mail up by it.
      if (still.length)
        await tx
          .update(user)
          .set({ defaultConnectionId: null })
          .where(and(eq(user.id, userId), inArray(user.defaultConnectionId, connectionIds)));
      // No old invite lets them back in: not one to a mailbox's address, nor one sent to their own
      // email, nor the one they came in by, whose id is their login's.
      await tx
        .update(invitation)
        .set({ status: 'canceled' })
        .where(
          and(
            eq(invitation.organizationId, organizationId),
            or(
              inArray(
                sql`lower(${invitation.email})`,
                still.map((c) => c.email.toLowerCase()),
              ),
              inArray(
                sql`lower(${invitation.sendTo})`,
                tx
                  .select({ email: sql`lower(${user.email})` })
                  .from(user)
                  .where(eq(user.id, userId)),
              ),
              inArray(
                invitation.id,
                tx
                  .select({ id: account.accountId })
                  .from(account)
                  .where(and(eq(account.userId, userId), eq(account.providerId, ZITADEL))),
              ),
            ),
          ),
        );
      return true;
    }),
  );
  if (moved) await profilesPassed(passed);
  return moved;
};

/**
 * Who gets the business mailboxes of a user deleting their account: per business, its owner, else
 * its longest-serving admin, passing over any who can't take them (`heirHasAddress` if that is
 * everyone). The heir of a business's only owner, mailboxes or not, is to become its owner
 * (`owner`). One that would be left with members but no one to run it, or to take its mailboxes,
 * refuses (`businessNeedsAdmin`); one with no one else in it closes with the user, so has no entry
 * here.
 */
export const mailboxHeirs = async (db: DB, userId: string) => {
  const heirs: {
    organizationId: string;
    userId: string;
    adminId: string;
    handoverId: string;
    owner: boolean;
  }[] = [];
  for (const mine of await db.query.member.findMany({ where: eq(member.userId, userId) })) {
    const { organizationId } = mine;
    const others = (
      await db
        .select({ userId: member.userId, role: member.role })
        .from(member)
        .where(eq(member.organizationId, organizationId))
        .orderBy(sql`${member.role} = 'owner' desc`, member.createdAt)
    ).filter((other) => other.userId !== userId);
    const theirs = await mailboxesOf(db, organizationId, userId);
    if (!others.length) continue;
    const admins = others.filter((other) => other.role !== 'member');
    if (!admins.length && (theirs.length || mine.role !== 'member'))
      throw new ReasonError('businessNeedsAdmin');
    const owner = mine.role === 'owner' && !others.some((other) => other.role === 'owner');
    if (!theirs.length && !owner) continue;
    // A retry, with nothing left to hand over, keeps whoever took their mailboxes. With mailboxes
    // left, the choice is made anew: old handovers may be from an earlier removal.
    const took = theirs.length
      ? []
      : await db
          .select({ userId: connection.userId })
          .from(handover)
          .innerJoin(connection, eq(connection.id, handover.connectionId))
          .where(
            and(eq(handover.organizationId, organizationId), eq(handover.removedUserId, userId)),
          );
    let heir = admins.find((admin) => took.some((t) => t.userId === admin.userId))?.userId;
    for (const admin of admins)
      if (!heir && (await canTake(db, admin.userId, theirs))) heir = admin.userId;
    if (!heir) throw new ReasonError('heirHasAddress');
    heirs.push({ organizationId, userId, adminId: heir, handoverId: `deletion-${mine.id}`, owner });
  }
  return heirs;
};

/** The businesses `userId` is in that someone else is in too. */
const sharedBusinesses = (db: Pick<DB, 'select' | 'selectDistinct'>, userId: string) =>
  db
    .selectDistinct({ organizationId: member.organizationId })
    .from(member)
    .where(
      and(
        ne(member.userId, userId),
        inArray(
          member.organizationId,
          db.select({ id: member.organizationId }).from(member).where(eq(member.userId, userId)),
        ),
      ),
    );

/**
 * Deletes `userId` with the mailboxes `connectionIds`, and all the database keeps under them. False,
 * with nothing deleted, if they hold another mailbox by now: deleting them would delete it too, and
 * it may be one a business just handed them. A business they were the last person in, with no
 * mailbox of its left in anyone else's hands, lets go of its domains, so whoever owns them can bring
 * them again. One with others still in it takes back their Zitadel role, which would let them in
 * again; the last person keeps theirs, or no one could. `owners` (mailboxHeirs' `owner` heirs)
 * become owners first; false, with nothing changed, if one no longer runs their business.
 */
export const deleteAccount = (
  db: DB,
  userId: string,
  connectionIds: string[],
  owners: { organizationId: string; adminId: string }[] = [],
) =>
  db.transaction(async (tx) => {
    const mine = (await tx.query.member.findMany({ where: eq(member.userId, userId) })).map(
      (m) => m.organizationId,
    );
    await lockBusinesses(tx, mine);
    const held = await heldBy(tx, userId, true);
    if (held.some((c) => !connectionIds.includes(c.id))) return false;
    const runs = ({ organizationId, adminId }: (typeof owners)[number]) =>
      and(
        eq(member.organizationId, organizationId),
        eq(member.userId, adminId),
        inArray(member.role, ['owner', 'admin']),
      );
    for (const heir of owners)
      if (!(await tx.query.member.findFirst({ columns: { id: true }, where: runs(heir) })))
        return false;
    const released = await tx
      .delete(organizationDomain)
      .where(
        and(
          inArray(organizationDomain.organizationId, mine),
          notExists(
            tx
              .select({ id: member.id })
              .from(member)
              .where(
                and(
                  eq(member.organizationId, organizationDomain.organizationId),
                  ne(member.userId, userId),
                ),
              ),
          ),
          notExists(
            tx
              .select({ id: connection.id })
              .from(connection)
              .where(
                and(
                  ne(connection.userId, userId),
                  eq(
                    sql`lower(split_part(${connection.email}, '@', 2))`,
                    organizationDomain.domain,
                  ),
                  inArray(
                    connection.providerId,
                    mailProviders.filter((p) => p.capabilities.heldByBusiness).map((p) => p.id),
                  ),
                ),
              ),
          ),
        ),
      )
      .returning({ domain: organizationDomain.domain });
    const domains = released.map((d) => d.domain);
    // Before the user goes: their own claims are found by them.
    for (const provider of mailProviders) await provider.dropDomains?.(tx, { userId, domains });
    // Last, and before the commit: if it fails nothing is deleted, and it can be tried again. The
    // new owners' roles come first, so a business is never left without one.
    for (const heir of owners) {
      await tx.update(member).set({ role: 'owner' }).where(runs(heir));
      await setRole(tx, zitadelConfig(env), env.ZITADEL_SERVICE_TOKEN, {
        userId: heir.adminId,
        organizationId: heir.organizationId,
        role: 'owner',
      });
    }
    for (const { organizationId } of await sharedBusinesses(tx, userId))
      await setRole(tx, zitadelConfig(env), env.ZITADEL_SERVICE_TOKEN, {
        userId,
        organizationId,
        role: null,
      });
    await tx.delete(user).where(eq(user.id, userId));
    return true;
  });

/** Deletes a gone account's archived chats. Logged if it fails: there is no account to go back to. */
export const dropChatArchive = (userId: string) =>
  clearChatArchive(userId).catch((error: unknown) =>
    logError('chat archive of a deleted account', error, undefined, { id: userId }),
  );

/**
 * Refuses, before anything changes, an account whose paid plan nobody could cancel once it is gone,
 * or whose role in a business others stay in we couldn't take: its mailboxes would move first.
 */
export const assertCanLeave = async (userId: string) => {
  for (const provider of mailProviders) await provider.assertCanLeave?.(userId);
  await withFreshDb(async (db) => {
    await basePlansToEnd(db, userId);
    for (const { organizationId } of await sharedBusinesses(db, userId))
      await assertRoleVisible(db, zitadelConfig(env), env.ZITADEL_SERVICE_TOKEN, {
        userId,
        organizationId,
      });
  });
};

/** Tries at deleting an account while mailboxes keep being handed to it. */
const LEAVE_ATTEMPTS = 3;

/**
 * Deletes `userId`: their businesses keep the business mailboxes, the rest go with them and are
 * returned. A mailbox handed to them, or an heir leaving, in between starts it over.
 */
export const leaveAndDelete = async (userId: string) => {
  await assertCanLeave(userId);
  for (let attempt = 0; attempt < LEAVE_ATTEMPTS; attempt++) {
    let moved = true;
    const heirs = await withFreshDb((db) => mailboxHeirs(db, userId));
    for (const heir of heirs) moved &&= await withDb((db) => handOverMailboxes(db, heir));
    if (!moved) continue;
    const owners = heirs.filter((heir) => heir.owner);
    const theirs = await withFreshDb((db) => heldBy(db, userId));
    const ids = theirs.map((mailbox) => mailbox.id);
    let deleted = false;
    await removeMailboxesAndPlans(
      ids,
      async () => (deleted = await withDb((db) => deleteAccount(db, userId, ids, owners))),
      userId,
    );
    if (!deleted) continue;
    await dropChatArchive(userId);
    return theirs;
  }
  throw new Error(`Mailboxes keep changing hands around ${userId}`);
};
