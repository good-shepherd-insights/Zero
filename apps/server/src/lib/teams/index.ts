/**
 * Businesses. A business is a Better Auth organization that owns one or more domains; whoever
 * brought its first domain is its owner, admins add domains and invite people, and each person
 * who accepts gets their own mailbox on one of its domains from the mail provider hosting it. Members, roles and invitations are the
 * organization plugin's; this module only adds what the plugin can't know (domains, mailboxes).
 */
import {
  account,
  connection,
  handover,
  member,
  organization as organizationTable,
  organizationDomain,
  session,
  user,
} from '../../db/schema';
import {
  and,
  eq,
  inArray,
  isNull,
  lt,
  ne,
  notExists,
  sql,
  type SQL,
  type SQLWrapper,
} from 'drizzle-orm';
import { createAuthMiddleware, organization } from 'better-auth/plugins';
import type { MailProvider } from '../mail-providers/types';
import { APIError } from 'better-auth/api';
import type { Auth } from '../auth';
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

/**
 * Deletes a stray account while it still holds nothing but its sign-up: unverified, never signed
 * in, no other login, mailbox or membership. Older than a verification link lasts
 * (`linkSeconds`), so its link can't sign in to the account that takes the address.
 */
export const releaseStray = (db: DB, id: string, linkSeconds: number) =>
  deleteAccountWithoutMail(
    db,
    id,
    eq(user.emailVerified, false),
    lt(user.createdAt, new Date(Date.now() - linkSeconds * 1000)),
    notExists(db.select({ id: session.id }).from(session).where(eq(session.userId, id))),
    notExists(
      db
        .select({ id: account.id })
        .from(account)
        .where(and(eq(account.userId, id), ne(account.providerId, 'credential'))),
    ),
  );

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
  db: DB,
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
 * row (e.g. a connection's `userId` and `email`); `organizationId` narrows to one business.
 */
export const memberBusiness = (
  db: Pick<DB, 'select'>,
  mailbox: { userId: string | SQLWrapper; email: string | SQLWrapper; organizationId?: string },
) =>
  db
    .select({ id: organizationDomain.organizationId })
    .from(organizationDomain)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, organizationDomain.organizationId),
        eq(member.userId, mailbox.userId),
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
/**
 * Whether `userId` is an owner or admin of the business that owns `email`'s domain: who changes
 * what reaches the whole business, e.g. its sending hours.
 */
export const managesMailboxBusiness = async (
  db: Pick<DB, 'select'>,
  userId: string,
  email: string,
) => {
  const [row] = await db
    .select({ id: member.id })
    .from(organizationDomain)
    .innerJoin(
      member,
      and(
        eq(member.organizationId, organizationDomain.organizationId),
        eq(member.userId, userId),
        inArray(member.role, ['owner', 'admin']),
      ),
    )
    .where(sql`lower(${organizationDomain.domain}) = lower(split_part(${email}, '@', 2))`)
    .limit(1);
  return !!row;
};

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
 * Gives `domain` to the business `userId` runs (owns, else administers; the oldest), or to a
 * new one they own if they run none, once: called by a mail provider when it starts hosting the
 * domain. `mailProvider` is that provider's id.
 */
export const attachDomain = async (
  auth: Auth,
  db: DB,
  input: { domain: string; userId: string; mailProvider: string },
) => {
  const domain = input.domain.toLowerCase();
  if (await findBusiness(db, domain)) return;
  const [runs] = await db
    .select({ id: member.organizationId })
    .from(member)
    .where(and(eq(member.userId, input.userId), inArray(member.role, ['owner', 'admin'])))
    .orderBy(sql`${member.role} = 'owner' desc`, member.createdAt)
    .limit(1);
  // shortcut: two first domains of one user going live at once can make two businesses; merge by
  // hand, or lock on the user here if it is ever seen.
  const organizationId = runs?.id ?? (await createBusiness(auth, db, domain, input.userId));
  // A retried webhook racing the first one: the domain is the key, so the other one attached it.
  await db
    .insert(organizationDomain)
    .values({ domain, organizationId, mailProvider: input.mailProvider })
    .onConflictDoNothing();
};

/** A new business owned by `ownerId`, named and keyed by its first domain. */
const createBusiness = async (auth: Auth, db: DB, domain: string, ownerId: string) => {
  const bySlug = () =>
    db.query.organization.findFirst({ where: eq(organizationTable.slug, domain) });
  await auth.api
    .createOrganization({ body: { name: domain, slug: domain, userId: ownerId } })
    // A retried webhook racing the first one: the slug is unique, so the other one made it.
    .catch(async (error: unknown) => {
      if (!(await bySlug())) throw error;
    });
  // The plugin adds the owner after the organization, outside a transaction: finish that.
  const business = await bySlug();
  if (!business) throw new Error(`No business on ${domain}`);
  const owner = await db.query.member.findFirst({
    where: and(eq(member.organizationId, business.id), eq(member.role, 'owner')),
  });
  // A business left by an earlier failure is reused only by the user who was making it.
  if (owner && owner.userId !== ownerId) throw new Error(`${domain}'s business has another owner`);
  if (!owner)
    await auth.api.addMember({
      body: { organizationId: business.id, userId: ownerId, role: 'owner' },
    });
  return business.id;
};
