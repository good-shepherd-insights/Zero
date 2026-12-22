/** What happens to a leaver's business mailboxes: the business keeps them, mail and all. */
import {
  connection,
  invitation,
  member,
  organization,
  organizationDomain,
  user,
} from '../../db/schema';
import { businessDomains, businessMailboxes, holdMailboxes, memberBusiness } from '.';
import { clearChatArchive, moveWithoutChats } from '../chat-attachments';
import { and, eq, exists, inArray, notExists, sql } from 'drizzle-orm';
import { findMailProvider } from '../mail-providers';
import { removeMailboxes } from '../remove-mailbox';
import { ReasonError } from '../error-reasons';
import { withDb } from '../server-utils';
import type { DB } from '../../db';

const mailboxesOf = async (
  db: Pick<DB, 'query' | 'select'>,
  organizationId: string,
  userId: string,
) =>
  businessMailboxes(
    await db.query.connection.findMany({ where: eq(connection.userId, userId) }),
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
const canTake = async (db: DB, adminId: string, theirs: { email: string }[]) =>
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

/** Holds a business still for this transaction: its mailboxes move and its people leave in turn. */
const lockBusinesses = async (tx: Pick<DB, 'select'>, ids: string[]) =>
  tx
    .select({ id: organization.id })
    .from(organization)
    .where(inArray(organization.id, ids))
    // One order for everyone, so two people leaving the same businesses never wait on each other.
    .orderBy(organization.id)
    .for('update');

/**
 * Moves every mailbox `userId` holds on the business's domains to `adminId`, held there for the
 * next person invited to its address. Safe to retry. `handoverId` names the leaving. False, with
 * nothing moved, if `adminId` no longer runs the business by then.
 */
export const handOverMailboxes = async (
  db: DB,
  input: { organizationId: string; userId: string; adminId: string; handoverId: string },
) => {
  const { organizationId, userId, adminId, handoverId } = input;
  const theirs = await mailboxesOf(db, organizationId, userId);
  const connectionIds = theirs.map((c) => c.id);
  if (theirs.length && !(await canTake(db, adminId, theirs)))
    throw new ReasonError('heirHasAddress');
  // Their chats stay theirs, out of reach of whoever gets the mailbox next.
  return moveWithoutChats({ connectionIds, userId, name: handoverId }, () =>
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
      // Only what is still theirs: another admin may have taken it since.
      const still = (await mailboxesOf(tx, organizationId, userId)).filter((c) =>
        connectionIds.includes(c.id),
      );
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
      // Their invite can't reopen once the mailbox is gone.
      const address = (await tx.query.user.findFirst({ where: eq(user.id, userId) }))?.email;
      if (address)
        await tx
          .update(invitation)
          .set({ status: 'canceled' })
          .where(and(eq(invitation.organizationId, organizationId), eq(invitation.email, address)));
      return true;
    }),
  );
};

/**
 * Who gets the business mailboxes of a user deleting their account: per business, its owner, else
 * its longest-serving admin, passing over any who can't take them (`heirHasAddress` if that is
 * everyone). A business with members but no one else to run it refuses (`businessNeedsAdmin`);
 * one with no one else in it closes with the user, so has no entry here.
 */
export const mailboxHeirs = async (db: DB, userId: string) => {
  const heirs: { organizationId: string; userId: string; adminId: string; handoverId: string }[] =
    [];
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
    if (!others.length || !theirs.length) continue;
    const admins = others.filter((other) => other.role !== 'member');
    if (!admins.length) throw new ReasonError('businessNeedsAdmin');
    let heir: string | undefined;
    for (const admin of admins)
      if (!heir && (await canTake(db, admin.userId, theirs))) heir = admin.userId;
    if (!heir) throw new ReasonError('heirHasAddress');
    heirs.push({ organizationId, userId, adminId: heir, handoverId: `deletion-${mine.id}` });
  }
  return heirs;
};

/**
 * Deletes `userId` with the mailboxes `connectionIds`, and all the database keeps under them. False,
 * with nothing deleted, if they hold another mailbox by now: deleting them would delete it too, and
 * it may be one a business just handed them. A business they were the last person in lets go of its
 * domains, so whoever owns them can bring them again.
 */
export const deleteAccount = (db: DB, userId: string, connectionIds: string[]) =>
  db.transaction(async (tx) => {
    const mine = (await tx.query.member.findMany({ where: eq(member.userId, userId) })).map(
      (m) => m.organizationId,
    );
    await lockBusinesses(tx, mine);
    const held = await tx.query.connection.findMany({
      columns: { id: true },
      where: eq(connection.userId, userId),
    });
    if (held.some((c) => !connectionIds.includes(c.id))) return false;
    await tx.delete(user).where(eq(user.id, userId));
    await tx
      .delete(organizationDomain)
      .where(
        and(
          inArray(organizationDomain.organizationId, mine),
          notExists(
            tx
              .select({ id: member.id })
              .from(member)
              .where(eq(member.organizationId, organizationDomain.organizationId)),
          ),
        ),
      );
    return true;
  });

/** Tries at deleting an account while mailboxes keep being handed to it. */
const LEAVE_ATTEMPTS = 3;

/**
 * Deletes `userId`: their businesses keep the business mailboxes, the rest go with them and are
 * returned. A mailbox handed to them, or an heir leaving, in between starts it over.
 */
export const leaveAndDelete = async (userId: string) => {
  for (let attempt = 0; attempt < LEAVE_ATTEMPTS; attempt++) {
    const theirs = await withDb(async (db) => {
      for (const heir of await mailboxHeirs(db, userId))
        if (!(await handOverMailboxes(db, heir))) return;
      return db.query.connection.findMany({ where: eq(connection.userId, userId) });
    });
    if (!theirs) continue;
    // After the handover, which archives their chats on what the business keeps.
    await clearChatArchive(userId);
    const ids = theirs.map((mailbox) => mailbox.id);
    let deleted = false;
    await removeMailboxes(ids, async () => {
      deleted = await withDb((db) => deleteAccount(db, userId, ids));
    });
    if (deleted) return theirs;
  }
  throw new Error(`Mailboxes keep changing hands around ${userId}`);
};
