/**
 * Businesses. A business is a Better Auth organization, made from its Zitadel organization at its
 * owner's first sign-in (lib/zitadel.ts), that owns one or more domains; admins add domains and
 * invite people, and each person
 * who accepts gets their own mailbox on one of its domains from the mail provider hosting it. Members, roles and invitations are the
 * organization plugin's; this module only adds what the plugin can't know (domains, mailboxes).
 */
import {
  connection,
  handover,
  member,
  organization as organizationTable,
  organizationDomain,
  user,
} from '../../db/schema';
import { and, eq, inArray, isNull, notExists, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import type { MailProvider } from '../mail-providers/types';
import type { MailProviderId } from '../mail-providers/ids';
import { organization } from 'better-auth/plugins';
import type { DB } from '../../db';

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

/** Gives mailboxes to `toUserId`: their rows, then the provider's own state (see transferMailbox). */
const moveMailboxes = async (
  db: Pick<DB, 'update'>,
  provider: Pick<MailProvider, 'transferMailbox'> | undefined,
  ids: string[],
  toUserId: string,
) => {
  await db
    .update(connection)
    .set({ userId: toUserId, updatedAt: new Date() })
    .where(inArray(connection.id, ids));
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
    await moveMailboxes(tx, provider, input.ids, input.adminId);
  });

/**
 * Gives a held mailbox to `toUserId`, once: the handover is claimed first, so of two accepts
 * one gets it. False if it was already taken.
 */
export const takeOverMailbox = (
  db: DB,
  provider: Pick<MailProvider, 'transferMailbox'> | undefined,
  input: { connectionId: string; organizationId: string; toUserId: string },
) =>
  db.transaction(async (tx) => {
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
    await moveMailboxes(tx, provider, [held.connectionId], input.toUserId);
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
    .where(and(eq(member.userId, input.userId), inArray(member.role, ['owner', 'admin'])))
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
