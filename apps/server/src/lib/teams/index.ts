/**
 * Businesses. A business is a Better Auth organization whose slug is its domain; the domain's
 * owner is its owner, admins invite people, and each person who accepts gets their own mailbox
 * on the domain from the mail provider that hosts it. Members, roles and invitations are the
 * organization plugin's; this module only adds what the plugin can't know (domains, mailboxes).
 */
import { createAuthMiddleware, organization } from 'better-auth/plugins';
import {
  account,
  connection,
  handover,
  member,
  organization as organizationTable,
  session,
  user,
} from '../../db/schema';
import type { MailProvider } from '../mail-providers/types';
import { APIError } from 'better-auth/api';
import type { Auth } from '../auth';
import type { DB } from '../../db';
import { and, eq, inArray, isNull, lt, ne, notExists, type SQL } from 'drizzle-orm';

/** How long an invite link works. */
const INVITE_DAYS = 7;
/** Requests per minute per IP to the anonymous invite page. */
export const INVITE_PAGE_LIMIT = 20;

export const teamsPlugin = () =>
  organization({ invitationExpiresIn: INVITE_DAYS * 24 * 60 * 60 });

/**
 * Organizations come only from domains, and joining or leaving one is tied to a mailbox, so
 * browsers may not call the plugin's endpoints at all: the team router and createBusiness call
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
    ? onAddress.account.emailVerified && (invite.status === 'pending' || invite.status === 'accepted')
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
        notExists(db.select({ id: connection.id }).from(connection).where(eq(connection.userId, id))),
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

/** The business on `domain`, or undefined. */
export const findBusiness = (db: DB, domain: string) =>
  db.query.organization.findFirst({ where: eq(organizationTable.slug, domain.toLowerCase()) });

/** The provider that opens mailboxes on a business's domain. */
export const businessMailProvider = (business: { metadata: string | null }): string | undefined => {
  try {
    return (JSON.parse(business.metadata || '{}') as { mailProvider?: string }).mailProvider;
  } catch {
    return undefined;
  }
};

/**
 * Makes `domain` a business owned by `ownerId`, once: called by a mail provider when it starts
 * hosting the domain. `mailProvider` is that provider's id.
 */
export const createBusiness = async (
  auth: Auth,
  db: DB,
  input: { domain: string; ownerId: string; mailProvider: string },
) => {
  if (!(await findBusiness(db, input.domain)))
    await auth.api
      .createOrganization({
        body: {
          name: input.domain,
          slug: input.domain.toLowerCase(),
          userId: input.ownerId,
          metadata: { mailProvider: input.mailProvider },
        },
      })
      // A retried webhook racing the first one: the slug is unique, so the other one made it.
      .catch(async (error: unknown) => {
        if (!(await findBusiness(db, input.domain))) throw error;
      });
  // The plugin adds the owner after the organization, outside a transaction: finish that.
  const business = await findBusiness(db, input.domain);
  if (!business) throw new Error(`No business on ${input.domain}`);
  const owner = await db.query.member.findFirst({
    where: and(eq(member.organizationId, business.id), eq(member.role, 'owner')),
  });
  if (!owner)
    await auth.api.addMember({
      body: { organizationId: business.id, userId: input.ownerId, role: 'owner' },
    });
};
