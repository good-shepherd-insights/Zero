/**
 * Businesses. A business is a Better Auth organization, made from its Zitadel organization at its
 * owner's first sign-in (lib/zitadel.ts), that owns one or more domains; admins add domains and
 * invite people, and each person who accepts gets their own mailbox on one of its domains from the
 * mail provider hosting it. Members, roles and invitations are the organization plugin's; this
 * module only adds what the plugin can't know (domains, mailboxes).
 */
import {
  connection,
  handover,
  hostedMailbox,
  member,
  organization as organizationTable,
  organizationDomain,
  user,
} from '../../db/schema';
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  notExists,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import type { MailProvider } from '../mail-providers/types';
import type { MailProviderId } from '../mail-providers/ids';
import { organization } from 'better-auth/plugins';
import { alias } from 'drizzle-orm/pg-core';
import type { DB } from '../../db';

/** The roles that run a business: they change what holds for all of it. */
export const MANAGERS = ['owner', 'admin'];

/** How long an invite link works. */
const INVITE_DAYS = 7;

export const teamsPlugin = () => organization({ invitationExpiresIn: INVITE_DAYS * 24 * 60 * 60 });

/**
 * Organizations come only from domains, and joining or leaving one is tied to a mailbox, so
 * browsers may not call the plugin's endpoints at all: the team router and attachDomain call
 * it from the server, after their own checks. Those calls carry no request and pass.
 */
export const teamsGuard = createAuthMiddleware(async (ctx) => {
  if (ctx.request && ctx.path.startsWith('/organization/')) throw new APIError('FORBIDDEN');
});

/**
 * Whether an invite can still be joined. A retry after a failure part way finds the account the
 * invite made (verified, which public sign-up can't do for an address with no mailbox yet) and
 * finishes; an address whose mailbox is open, or a verified account the invite didn't make
 * holds, is closed. (An unverified one is passed in as no account, when it can be taken over.)
 */
export const inviteOpen = (
  invite: { status: string; expiresAt: Date },
  onAddress: { account?: { emailVerified: boolean } | null; mailbox?: unknown },
) =>
  invite.expiresAt > new Date() &&
  !onAddress.mailbox &&
  (onAddress.account
    ? onAddress.account.emailVerified &&
      (invite.status === 'pending' || invite.status === 'accepted')
    : invite.status === 'pending');

/**
 * Deletes an account in one statement, only while it holds no mailbox or membership and meets
 * `also`, so no mail goes with it. True if it was deleted.
 */
// shortcut: deletes at the database, so auth's beforeDelete (Autumn billing cancel) doesn't run;
// fine while billing is off, upgrade when billing is centralized across products.
export const deleteAccountWithoutMail = async (db: DB, id: string, ...also: SQL[]) => {
  const gone = await db
    .delete(user)
    .where(
      and(
        eq(user.id, id),
        notExists(
          db.select({ id: connection.id }).from(connection).where(eq(connection.userId, id)),
        ),
        notExists(db.select({ id: member.id }).from(member).where(eq(member.userId, id))),
        ...also,
      ),
    )
    .returning({ id: user.id });
  return gone.length > 0;
};

/** Holds businesses still for this transaction: their mailboxes and people move one at a time. */
export const lockBusinesses = async (tx: Pick<DB, 'select'>, ids: string[]) =>
  tx
    .select({ id: organizationTable.id })
    .from(organizationTable)
    .where(inArray(organizationTable.id, ids))
    // One order for everyone, so two people leaving the same businesses never wait on each other.
    .orderBy(organizationTable.id)
    .for('update');

/**
 * What a mailbox's row becomes when it passes to `userId`: theirs, under their own name, without
 * the last holder's photo. Call `profilesPassed` (lib/mailbox-profile.ts) once it is committed.
 */
export const passedTo = (userId: string) => ({
  userId,
  name: sql`(select ${user.name} from ${user} where ${user.id} = ${userId})`,
  picture: null,
  updatedAt: new Date(),
});

/**
 * Gives `fromUserId`'s mailboxes to `toUserId`: their rows, then the provider's own state (see
 * transferMailbox). Throws, for the transaction to undo, if one is no longer `fromUserId`'s.
 */
const moveMailboxes = async (
  db: Pick<DB, 'update'>,
  provider: Pick<MailProvider, 'transferMailbox'> | undefined,
  { ids, fromUserId, toUserId }: { ids: string[]; fromUserId: string; toUserId: string },
) => {
  const moved = await db
    .update(connection)
    .set(passedTo(toUserId))
    .where(and(inArray(connection.id, ids), eq(connection.userId, fromUserId)))
    .returning({ id: connection.id });
  if (moved.length !== ids.length) throw new Error('A mailbox changed hands during its move');
  for (const connectionId of ids) await provider?.transferMailbox?.({ connectionId, toUserId });
};

/** A removed member's mailboxes go to the admin who removed them, held for the next invitee. */
export const holdMailboxes = (
  db: Pick<DB, 'transaction'>,
  provider: Pick<MailProvider, 'transferMailbox'> | undefined,
  input: { ids: string[]; organizationId: string; removedUserId: string; adminId: string },
) =>
  db.transaction(async (tx) => {
    await tx
      .insert(handover)
      .values(
        input.ids.map((connectionId) => ({
          connectionId,
          organizationId: input.organizationId,
          removedUserId: input.removedUserId,
        })),
      )
      .onConflictDoUpdate({
        target: handover.connectionId,
        set: { organizationId: input.organizationId, removedUserId: input.removedUserId },
      });
    await moveMailboxes(tx, provider, {
      ids: input.ids,
      fromUserId: input.removedUserId,
      toUserId: input.adminId,
    });
  });

/**
 * Gives a mailbox `fromUserId` holds for the business to `toUserId`, once: the handover is claimed
 * first, so of two accepts one gets it. False if it was already taken.
 */
export const takeOverMailbox = (
  db: DB,
  provider: Pick<MailProvider, 'transferMailbox'> | undefined,
  input: { connectionId: string; organizationId: string; fromUserId: string; toUserId: string },
) =>
  db.transaction(async (tx) => {
    await lockBusinesses(tx, [input.organizationId]);
    const [held] = await tx
      .delete(handover)
      .where(
        and(
          eq(handover.connectionId, input.connectionId),
          eq(handover.organizationId, input.organizationId),
        ),
      )
      .returning();
    if (!held) return false;
    await tx
      .update(user)
      .set({ defaultConnectionId: held.connectionId })
      .where(and(eq(user.id, input.toUserId), isNull(user.defaultConnectionId)));
    await moveMailboxes(tx, provider, { ...input, ids: [held.connectionId] });
    return true;
  });

/** The business that owns `domain` and the provider hosting it, or undefined. */
export const findBusiness = async (db: Pick<DB, 'select'>, domain: string) => {
  const [found] = await db
    .select({ business: organizationTable, mailProvider: organizationDomain.mailProvider })
    .from(organizationDomain)
    .innerJoin(organizationTable, eq(organizationTable.id, organizationDomain.organizationId))
    .where(eq(organizationDomain.domain, domain.toLowerCase()));
  return found;
};

/**
 * The business that owns `email`'s domain, only if `userId` is one of its members: the one rule
 * for whether a mailbox belongs to a business. Each value may be SQL, to test an outer query's
 * row (e.g. a connection's `userId` and `email`); `organizationId` narrows to one business, and
 * `roles` to members holding one of them (e.g. owners and admins, who change business-wide rules).
 */
export const memberBusiness = (
  db: Pick<DB, 'select'>,
  mailbox: {
    userId: string | SQLWrapper;
    email: string | SQLWrapper;
    organizationId?: string;
    roles?: string[];
  },
) =>
  db
    .select({ id: organizationDomain.organizationId })
    .from(organizationDomain)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, organizationDomain.organizationId),
        eq(member.userId, mailbox.userId),
        mailbox.roles && inArray(member.role, mailbox.roles),
      ),
    )
    .where(
      and(
        eq(organizationDomain.domain, sql`lower(split_part(${mailbox.email}, '@', 2))`),
        mailbox.organizationId === undefined
          ? undefined
          : eq(organizationDomain.organizationId, mailbox.organizationId),
      ),
    );

/** The organization of each mailbox `where` finds, with its signature; none for a personal mailbox. */
export const organizationSignatures = (db: Pick<DB, 'select'>, where: SQL) =>
  db
    .select({
      connectionId: connection.id,
      organizationId: organizationTable.id,
      name: organizationTable.name,
      html: organizationTable.signature,
      role: member.role,
    })
    .from(connection)
    .innerJoin(organizationTable, inArray(organizationTable.id, memberBusiness(db, connection)))
    .innerJoin(
      member,
      and(eq(member.organizationId, organizationTable.id), eq(member.userId, connection.userId)),
    )
    .where(where);

/**
 * The people a business mailbox can write to as colleagues: everyone else with a mailbox on the
 * domains of the business that `mailbox` belongs to, from `providerIds` (`businessProviders`).
 * Nobody for a mailbox that isn't a business's, or whose holder is no longer a member.
 */
export const colleaguesOf = (
  db: Pick<DB, 'select' | 'selectDistinct'>,
  mailbox: { userId: string; email: string },
  providerIds: MailProviderId[],
) =>
  db
    .selectDistinct({
      email: sql<string>`lower(${connection.email})`,
      name: sql<string>`coalesce(nullif(${connection.name}, ''), ${user.name})`,
    })
    .from(organizationDomain)
    .innerJoin(member, eq(member.organizationId, organizationDomain.organizationId))
    .innerJoin(user, eq(user.id, member.userId))
    .innerJoin(
      connection,
      and(
        eq(connection.userId, member.userId),
        eq(organizationDomain.domain, sql`lower(split_part(${connection.email}, '@', 2))`),
      ),
    )
    .where(
      and(
        inArray(organizationDomain.organizationId, memberBusiness(db, mailbox)),
        inArray(connection.providerId, providerIds),
        sql`lower(${connection.email}) <> ${mailbox.email.toLowerCase()}`,
      ),
    )
    .orderBy(sql`2`, sql`1`);

/**
 * The photos `viewerId` sees of the people they share a business with (themselves included): those
 * on the business's domains, from `providerIds` (`photoProviders`). `connectionId` narrows to one mailbox.
 */
export const colleaguePhotos = (
  db: Pick<DB, 'selectDistinct'>,
  viewerId: string,
  providerIds: MailProviderId[],
  connectionId?: string,
) => {
  const viewer = alias(member, 'viewer');
  return db
    .selectDistinct({
      email: connection.email,
      picture: connection.picture,
    })
    .from(viewer)
    .innerJoin(member, eq(member.organizationId, viewer.organizationId))
    .innerJoin(connection, eq(connection.userId, member.userId))
    .innerJoin(
      organizationDomain,
      and(
        eq(organizationDomain.organizationId, viewer.organizationId),
        eq(organizationDomain.domain, sql`lower(split_part(${connection.email}, '@', 2))`),
      ),
    )
    .where(
      and(
        eq(viewer.userId, viewerId),
        isNotNull(connection.picture),
        inArray(connection.providerId, providerIds),
        connectionId === undefined ? undefined : eq(connection.id, connectionId),
      ),
    );
};

/**
 * Of a member's mailboxes, the ones the business keeps when they leave: on its domains, from a
 * provider whose mailboxes the business holds. Their own logins there stay with the member.
 */
export const businessMailboxes = <T extends { email: string; providerId: string }>(
  mailboxes: T[],
  domains: string[],
  provider: (id: string) => Pick<MailProvider, 'capabilities'> | undefined,
) =>
  mailboxes.filter(
    (c) =>
      domains.includes(c.email.toLowerCase().split('@')[1] ?? '') &&
      !!provider(c.providerId)?.capabilities.heldByBusiness,
  );

/** The business's mailboxes whose sending is suspended, from `providerIds` (`businessProviders`). */
export const pausedMailboxes = (
  db: Pick<DB, 'select'>,
  organizationId: string,
  providerIds: MailProviderId[],
) =>
  db
    .select({ connectionId: connection.id, userId: connection.userId })
    .from(hostedMailbox)
    .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
    .where(
      and(
        eq(hostedMailbox.status, 'suspended'),
        inArray(connection.providerId, providerIds),
        exists(
          memberBusiness(db, {
            userId: connection.userId,
            email: connection.email,
            organizationId,
          }),
        ),
      ),
    );

/** The domains `organizationId` owns. */
export const businessDomains = async (db: Pick<DB, 'select'>, organizationId: string) =>
  (
    await db
      .select({ domain: organizationDomain.domain })
      .from(organizationDomain)
      .where(eq(organizationDomain.organizationId, organizationId))
  ).map((d) => d.domain);

/**
 * Gives `domain` to the business `userId` runs (owns, else administers; the oldest), once: called
 * by a mail provider when it starts hosting the domain. `mailProvider` is that provider's id.
 * Businesses come from Zitadel (lib/zitadel.ts), so someone who runs none can't bring a domain.
 */
export const attachDomain = async (
  db: DB,
  input: { domain: string; userId: string; mailProvider: MailProviderId },
) => {
  const domain = input.domain.toLowerCase();
  if (await findBusiness(db, domain)) return;
  const [runs] = await db
    .select({ id: member.organizationId })
    .from(member)
    .where(and(eq(member.userId, input.userId), inArray(member.role, MANAGERS)))
    .orderBy(sql`${member.role} = 'owner' desc`, member.createdAt)
    .limit(1);
  if (!runs) throw new Error(`${input.userId} runs no business to give ${domain} to`);
  const organizationId = runs.id;
  // A retried webhook racing the first one: the domain is the key, so the other one attached it.
  await db
    .insert(organizationDomain)
    .values({ domain, organizationId, mailProvider: input.mailProvider })
    .onConflictDoNothing();
};
