/** What happens to a leaver's business mailboxes: the business keeps them, mail and all. */
import { businessDomains, businessMailboxes, holdMailboxes, memberBusiness } from '.';
import { connection, invitation, member, user } from '../../db/schema';
import { and, eq, exists, inArray, sql } from 'drizzle-orm';
import { moveWithoutChats } from '../chat-attachments';
import { findMailProvider } from '../mail-providers';
import { ReasonError } from '../error-reasons';
import type { DB } from '../../db';

const mailboxesOf = async (db: DB, organizationId: string, userId: string) =>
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

/**
 * Moves every mailbox `userId` holds on the business's domains to `adminId`, held there for the
 * next person invited to its address. Safe to retry. `handoverId` names the leaving.
 */
export const handOverMailboxes = async (
  db: DB,
  input: { organizationId: string; userId: string; adminId: string; handoverId: string },
) => {
  const { organizationId, userId, adminId, handoverId } = input;
  const theirs = await mailboxesOf(db, organizationId, userId);
  // Their chats stay theirs, out of reach of whoever gets the mailbox next.
  await moveWithoutChats(
    { connectionIds: theirs.map((c) => c.id), userId, name: handoverId },
    async () => {
      // Each through the provider that hosts it.
      for (const providerId of new Set(theirs.map((c) => c.providerId)))
        await holdMailboxes(db, findMailProvider(providerId), {
          ids: theirs.filter((c) => c.providerId === providerId).map((c) => c.id),
          organizationId,
          removedUserId: userId,
          adminId,
        });
    },
  );
  // Their default mailbox, if it moved; some routes look mail up by it.
  if (theirs.length)
    await db
      .update(user)
      .set({ defaultConnectionId: null })
      .where(
        and(
          eq(user.id, userId),
          inArray(
            user.defaultConnectionId,
            theirs.map((c) => c.id),
          ),
        ),
      );
  // Their invite can't reopen once the mailbox is gone.
  const address = (await db.query.user.findFirst({ where: eq(user.id, userId) }))?.email;
  if (address)
    await db
      .update(invitation)
      .set({ status: 'canceled' })
      .where(and(eq(invitation.organizationId, organizationId), eq(invitation.email, address)));
};

/**
 * Who gets the business mailboxes of a user deleting their account: per business, its owner, else
 * its longest-serving admin. A business with members but no one else to run it refuses
 * (`businessNeedsAdmin`); one with no one else in it closes with the user, so has no entry here.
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
    if (!others.length || !(await mailboxesOf(db, organizationId, userId)).length) continue;
    const heir = others.find((other) => other.role !== 'member');
    if (!heir) throw new ReasonError('businessNeedsAdmin');
    heirs.push({ organizationId, userId, adminId: heir.userId, handoverId: `deletion-${mine.id}` });
  }
  return heirs;
};
