/**
 * team.*: the business of the active mailbox, inviting people to it, and accepting an invite.
 * Members, roles and invitations are Better Auth's organization plugin (lib/teams), which
 * browsers can't call: each procedure here adds what the plugin doesn't check, then calls it.
 */
import {
  businessDomains,
  businessMailboxes,
  findBusiness,
  deleteAccountWithoutMail,
  holdMailboxes,
  inviteOpen,
  memberBusiness,
  releaseStray,
  takeOverMailbox,
} from '../../lib/teams';
import { createRateLimiterMiddleware, privateProcedure, publicProcedure, router } from '../trpc';
import { connection, handover, invitation, member, organization, user } from '../../db/schema';
import { getZeroAgent, getZeroDB, withDb } from '../../lib/server-utils';
import { findMailProvider } from '../../lib/mail-providers';
import { inviteEmail } from '../../lib/teams/invite-email';
import { localPartSchema } from '../../lib/schemas';
import { and, eq, inArray, lt } from 'drizzle-orm';
import { poolReport } from '../../lib/usage';
import { APIError } from 'better-auth/api';
import type { Auth } from '../../lib/auth';
import { TRPCError } from '@trpc/server';
import type { DB } from '../../db';
import { env } from '../../env';
import { z } from 'zod';

/**
 * Rethrows Better Auth's errors as tRPC's. The app shows the message only when it is one of
 * Better Auth's own fixed error texts.
 */
const toTrpc =
  (auth: Auth) =>
  (error: unknown): never => {
    if (!(error instanceof APIError)) throw error;
    const code =
      error.status === 'FORBIDDEN' || error.status === 'UNAUTHORIZED'
        ? error.status
        : 'BAD_REQUEST';
    const known = Object.values<string>(auth.$ERROR_CODES).includes(error.message);
    throw new TRPCError({
      code,
      message: known ? error.message : 'That did not work',
      cause: error,
    });
  };

const invitePageLimit = createRateLimiterMiddleware('team-invite-page');

/**
 * Who holds `address`. The mailbox is found by address, whoever holds it now; a removed
 * member's is held by an admin as a `handover`, which the next person invited takes over.
 * Where sign-in needs a verified email, an account someone signed up with first and never
 * verified is `stray`: it never signed in, so an invite may take the address over from it
 * (releaseStray makes sure).
 */
const onAddress = async (db: DB, address: string, verifiedSignIn: boolean) => {
  const [found, mailbox] = await Promise.all([
    db.query.user.findFirst({ where: eq(user.email, address) }),
    db.query.connection.findFirst({ where: eq(connection.email, address) }),
  ]);
  const held =
    mailbox &&
    (await db.query.handover.findFirst({ where: eq(handover.connectionId, mailbox.id) }));
  const stray = verifiedSignIn && found && !found.emailVerified ? found : undefined;
  return {
    account: stray ? undefined : found,
    mailbox: held ? undefined : mailbox,
    handover: held || undefined,
    stray,
  };
};

/** Whether sign-in needs a verified email, as auth is configured. */
const verifiedSignIn = async (auth: Auth) =>
  !!(await auth.$context).options.emailAndPassword?.requireEmailVerification;

/** An invite with its business and inviter, if its address is on one of the business's domains. */
const findInvite = (id: string, auth: Auth) =>
  withDb(async (db) => {
    const [row] = await db
      .select({ invite: invitation, business: organization, inviter: user.name })
      .from(invitation)
      .innerJoin(organization, eq(organization.id, invitation.organizationId))
      .innerJoin(user, eq(user.id, invitation.inviterId))
      .where(eq(invitation.id, id));
    if (!row) return undefined;
    const domain = row.invite.email.split('@')[1] ?? '';
    const at = await findBusiness(db, domain);
    if (at?.business.id !== row.business.id) return undefined;
    const held = await onAddress(db, row.invite.email, await verifiedSignIn(auth));
    return {
      ...row,
      ...held,
      domain,
      mailProvider: at.mailProvider,
      open: inviteOpen(row.invite, held),
    };
  });

/** The business, if `userId` is its owner or an admin; FORBIDDEN otherwise. */
const findAdminBusiness = async (db: DB, organizationId: string, userId: string) => {
  const [business, me] = await Promise.all([
    db.query.organization.findFirst({ where: eq(organization.id, organizationId) }),
    db.query.member.findFirst({
      where: and(eq(member.organizationId, organizationId), eq(member.userId, userId)),
    }),
  ]);
  if (!business || !me || me.role === 'member') throw new TRPCError({ code: 'FORBIDDEN' });
  return { ...business, callerRole: me.role };
};

/** Making, changing or removing an admin is the owner's alone: admins manage members only. */
const ownerOnly = (business: { callerRole: string }) => {
  if (business.callerRole !== 'owner')
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Only the owner can change an admin' });
};

/** How long Better Auth's verification links work when not configured (its own default). */
const VERIFY_LINK_DEFAULT_SECONDS = 3600;

/** A member of the business, so a member id from one business can't act on another. */
const findMember = (organizationId: string, memberId: string) =>
  withDb(async (db) => {
    const found = await db.query.member.findFirst({
      where: and(eq(member.id, memberId), eq(member.organizationId, organizationId)),
    });
    if (!found) throw new TRPCError({ code: 'NOT_FOUND' });
    return found;
  });

/** What getFullOrganization returns (its own type comes back untyped in this version). */
type FullBusiness = {
  id: string;
  name: string;
  members: { id: string; role: string; userId: string; user: { name: string; email: string } }[];
  invitations: (typeof invitation.$inferSelect)[];
};

export const teamRouter = router({
  /** The business that owns the active mailbox's domain, if the user belongs to it. */
  get: privateProcedure.query(async ({ ctx }) => {
    const mailbox = await (await getZeroDB(ctx.sessionUser.id)).findActiveConnection();
    const domain = mailbox?.email.split('@')[1];
    const at = domain && (await withDb((db) => findBusiness(db, domain)));
    if (!at) return null;
    // The plugin returns it only to members.
    const business: FullBusiness | null = await ctx.c.var.auth.api
      .getFullOrganization({
        headers: ctx.c.req.raw.headers,
        query: { organizationId: at.business.id },
      })
      .catch((error: unknown) => {
        if (error instanceof APIError) return null;
        throw error;
      });
    if (!business) return null;
    const me = business.members.find((m) => m.userId === ctx.sessionUser.id);
    if (!me) throw new TRPCError({ code: 'FORBIDDEN' });
    const myRole = me.role;
    // The invite id is the link's secret, so only those who can invite see invites.
    const pending =
      myRole === 'member' ? [] : business.invitations.filter((i) => i.status === 'pending');
    // Where each invite went and the name typed for it: ours, so the plugin doesn't return them.
    const ours = pending.length
      ? await withDb((db) =>
          db
            .select({ id: invitation.id, sendTo: invitation.sendTo, name: invitation.name })
            .from(invitation)
            .where(
              inArray(
                invitation.id,
                pending.map((i) => i.id),
              ),
            ),
        )
      : [];
    return {
      id: business.id,
      name: business.name,
      domain,
      myRole,
      members: business.members.map((m) => ({
        id: m.id,
        role: m.role,
        name: m.user.name,
        email: m.user.email,
      })),
      invites: pending.map((i) => ({ ...i, ...ours.find((o) => o.id === i.id) })),
      // Removed members' mailboxes; `released` once their address can be invited again.
      handedOver:
        myRole === 'member'
          ? []
          : await withDb(async (db) =>
              (
                await db
                  .select({
                    connectionId: handover.connectionId,
                    address: connection.email,
                    name: connection.name,
                    since: handover.createdAt,
                    removedUserId: handover.removedUserId,
                  })
                  .from(handover)
                  .innerJoin(connection, eq(connection.id, handover.connectionId))
                  // Only the mailboxes the caller holds: each admin releases their own.
                  .where(
                    and(
                      eq(handover.organizationId, business.id),
                      eq(connection.userId, ctx.sessionUser.id),
                    ),
                  )
              ).map(({ removedUserId, ...held }) => ({ ...held, released: !removedUserId })),
            ),
    };
  }),

  /** Invites someone to `localPart@domain`, emailed from the inviter's own address there. */
  invite: privateProcedure
    .input(
      z.object({
        organizationId: z.string(),
        localPart: localPartSchema,
        domain: z.string().trim().toLowerCase().min(1).max(253),
        name: z.string().trim().min(1).max(200),
        sendTo: z.string().trim().toLowerCase().email(),
        role: z.enum(['member', 'admin']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { business, address, from } = await withDb(async (db) => {
        // Before the address check, so it tells nothing to people who can't invite.
        const business = await findAdminBusiness(db, input.organizationId, ctx.sessionUser.id);
        const at = await findBusiness(db, input.domain);
        if (at?.business.id !== business.id)
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: "That domain isn't this business's",
          });
        const address = `${input.localPart}@${input.domain}`;
        const taken = await onAddress(db, address, await verifiedSignIn(ctx.c.var.auth));
        if (taken.account || taken.mailbox)
          throw new TRPCError({ code: 'CONFLICT', message: 'This address is already taken' });
        // The inviter's own mailbox on this domain, hosted by the domain's provider.
        const from = (
          await db.query.connection.findMany({ where: eq(connection.userId, ctx.sessionUser.id) })
        ).find(
          (c) =>
            c.email.toLowerCase().split('@')[1] === input.domain &&
            c.providerId === at.mailProvider,
        );
        return { business, address, from };
      });
      if (input.sendTo === address)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'Send the invite to an address they use today',
        });
      if (!from)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: `Invites are sent from your own address on ${input.domain}`,
        });

      // The plugin checks the caller may invite with this role; `resend` lets it invite again.
      const invite = await ctx.c.var.auth.api
        .createInvitation({
          headers: ctx.c.req.raw.headers,
          body: { organizationId: business.id, email: address, role: input.role, resend: true },
        })
        .catch(toTrpc(ctx.c.var.auth));
      await withDb((db) =>
        Promise.all([
          db
            .update(invitation)
            .set({ sendTo: input.sendTo, name: input.name })
            .where(eq(invitation.id, invite.id)),
          // An older invite to the same address stays "pending" in the plugin; this one replaces it.
          db
            .update(invitation)
            .set({ status: 'canceled' })
            .where(
              and(
                eq(invitation.organizationId, business.id),
                eq(invitation.email, address),
                eq(invitation.status, 'pending'),
                lt(invitation.expiresAt, new Date(invite.expiresAt)),
              ),
            ),
        ]),
      );
      await (
        await getZeroAgent(from.id)
      ).create(
        inviteEmail({
          to: input.sendTo,
          name: input.name,
          address,
          business: business.name,
          inviter: ctx.sessionUser.name || ctx.sessionUser.email,
          link: `${env.VITE_PUBLIC_APP_URL}/invite/${invite.id}`,
          expiresAt: new Date(invite.expiresAt),
        }),
      );
      return { id: invite.id };
    }),

  /**
   * Removes someone from the business. Like a workspace handover, their mail is kept: each of
   * their mailboxes on its domains moves to the admin who removed them, and they are signed out.
   */
  remove: privateProcedure
    .input(z.object({ organizationId: z.string(), memberId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const target = await findMember(input.organizationId, input.memberId);
      if (target.userId === ctx.sessionUser.id)
        throw new TRPCError({ code: 'BAD_REQUEST', message: "You can't remove yourself" });
      // Checked here too, because the handover runs first so a failed removal can be retried.
      if (target.role === 'owner') throw new TRPCError({ code: 'FORBIDDEN' });
      const business = await withDb((db) =>
        findAdminBusiness(db, input.organizationId, ctx.sessionUser.id),
      );
      // Admins remove members; only the owner removes an admin and takes their mailboxes.
      if (target.role !== 'member') ownerOnly(business);
      const address = await withDb(
        async (db) => (await db.query.user.findFirst({ where: eq(user.id, target.userId) }))?.email,
      );
      await withDb(async (db) => {
        const domains = await businessDomains(db, business.id);
        const theirs = businessMailboxes(
          await db.query.connection.findMany({ where: eq(connection.userId, target.userId) }),
          domains,
          findMailProvider,
        );
        // Each through the provider that hosts it.
        for (const providerId of new Set(theirs.map((c) => c.providerId)))
          await holdMailboxes(db, findMailProvider(providerId), {
            ids: theirs.filter((c) => c.providerId === providerId).map((c) => c.id),
            organizationId: business.id,
            removedUserId: target.userId,
            adminId: ctx.sessionUser.id,
          });
        // Their default mailbox, if it moved; some routes look mail up by it.
        if (theirs.length)
          await db
            .update(user)
            .set({ defaultConnectionId: null })
            .where(
              and(
                eq(user.id, target.userId),
                inArray(
                  user.defaultConnectionId,
                  theirs.map((c) => c.id),
                ),
              ),
            );
        // Their invite can't reopen once the mailbox is gone.
        if (address)
          await db
            .update(invitation)
            .set({ status: 'canceled' })
            .where(and(eq(invitation.organizationId, business.id), eq(invitation.email, address)));
      });
      await (await ctx.c.var.auth.$context).internalAdapter.deleteSessions(target.userId);
      await ctx.c.var.auth.api
        .removeMember({
          headers: ctx.c.req.raw.headers,
          body: { organizationId: business.id, memberIdOrEmail: target.id },
        })
        .catch(toTrpc(ctx.c.var.auth));
    }),

  /**
   * Frees a removed member's address so it can be invited again: deletes the account removed
   * with it, which holds no mail once its mailbox moved to an admin. The next person invited to
   * the address takes the mailbox over.
   */
  release: privateProcedure
    .input(z.object({ organizationId: z.string(), connectionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await withDb(async (db) => {
        await findAdminBusiness(db, input.organizationId, ctx.sessionUser.id);
        const held = await db.query.handover.findFirst({
          where: and(
            eq(handover.connectionId, input.connectionId),
            eq(handover.organizationId, input.organizationId),
          ),
        });
        if (!held) throw new TRPCError({ code: 'NOT_FOUND' });
        // Only the account removed with it; its id clears when that account is gone.
        if (held.removedUserId && !(await deleteAccountWithoutMail(db, held.removedUserId)))
          throw new TRPCError({
            code: 'CONFLICT',
            message: 'Their account still has another mailbox or team, so it was kept',
          });
      });
    }),

  /**
   * Lets a suspended hosted mailbox send again, with a clean problem count. Only an admin of the
   * business that holds the mailbox may: its holder can't lift its own suspension. False when it
   * was not suspended.
   */
  reactivateMailbox: privateProcedure
    .input(z.object({ connectionId: z.string() }))
    .mutation(({ ctx, input }) =>
      withDb(async (db) => {
        const mailbox = await db.query.connection.findFirst({
          where: eq(connection.id, input.connectionId),
        });
        // The business is the one its holder belongs to by its domain, never one the caller names.
        if (!mailbox) throw new TRPCError({ code: 'FORBIDDEN' });
        const [business] = await memberBusiness(db, mailbox);
        if (!business) throw new TRPCError({ code: 'FORBIDDEN' });
        await findAdminBusiness(db, business.id, ctx.sessionUser.id);
        const domains = await businessDomains(db, business.id);
        const reactivate = findMailProvider(mailbox.providerId)?.reactivate;
        if (!reactivate || !businessMailboxes([mailbox], domains, findMailProvider).length)
          throw new TRPCError({ code: 'FORBIDDEN' });
        return reactivate(input.connectionId);
      }),
    ),

  /** Makes a member an admin or back: the owner only (ownerOnly), and never the owner's own role. */
  updateRole: privateProcedure
    .input(
      z.object({
        organizationId: z.string(),
        memberId: z.string(),
        role: z.enum(['member', 'admin']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const target = await findMember(input.organizationId, input.memberId);
      if (target.role === 'owner') throw new TRPCError({ code: 'FORBIDDEN' });
      if (target.role !== 'member' || input.role !== 'member')
        ownerOnly(
          await withDb((db) => findAdminBusiness(db, input.organizationId, ctx.sessionUser.id)),
        );
      await ctx.c.var.auth.api
        .updateMemberRole({ headers: ctx.c.req.raw.headers, body: input })
        .catch(toTrpc(ctx.c.var.auth));
    }),

  /** Cancels an invite. The plugin checks the caller may, in the invite's own business. */
  cancelInvite: privateProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.c.var.auth.api
        .cancelInvitation({ headers: ctx.c.req.raw.headers, body: { invitationId: input.id } })
        .catch(toTrpc(ctx.c.var.auth));
    }),

  /** The business's sending this month, by day and by mailbox. Owners and admins only. */
  usage: privateProcedure.input(z.object({ organizationId: z.string() })).query(({ ctx, input }) =>
    withDb(async (db) => {
      const business = await findAdminBusiness(db, input.organizationId, ctx.sessionUser.id);
      const [domains, report] = await Promise.all([
        businessDomains(db, business.id),
        poolReport(db, `business:${business.id}`),
      ]);
      return {
        ...report,
        domains,
        senders: report.senders.map(({ userId, ...sender }) => ({
          ...sender,
          mine: userId === ctx.sessionUser.id,
        })),
      };
    }),
  ),

  /** What the invite page shows. The id is the secret the invite email carries. */
  invitation: publicProcedure
    .use(invitePageLimit)
    .input(z.object({ id: z.string().min(1).max(64) }))
    .query(async ({ ctx, input }) => {
      const row = await findInvite(input.id, ctx.c.var.auth);
      if (!row) return null;
      return {
        address: row.invite.email,
        name: row.invite.name,
        business: row.business.name,
        inviter: row.inviter,
        open: row.open,
      };
    }),

  /**
   * Joins: creates the invitee's account on their new address, accepts the invite, opens their
   * mailbox through the domain's mail provider and signs them in. An address that already has
   * an account signs in with its own password instead, so a retry after a failure part way
   * (account made, no mailbox yet) uses the password chosen the first time.
   */
  accept: publicProcedure
    .use(invitePageLimit)
    .input(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().trim().min(1).max(200),
        // Left out when signed in as the address's own account.
        password: z.string().min(8).max(128).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const row = await findInvite(input.id, ctx.c.var.auth);
      const gone = new TRPCError({
        code: 'NOT_FOUND',
        message: 'This invite has expired or was canceled',
      });
      if (!row?.open) throw gone;
      const { invite, business, domain } = row;
      const provider = findMailProvider(row.mailProvider);
      if (!provider?.openMailbox) throw new Error(`No mail provider opens mailboxes on ${domain}`);

      // Not public sign-up: the address has no mailbox yet, so nothing is mailed to it, and
      // opening the emailed link proves they hold the address the invite went to.
      const auth = await ctx.c.var.auth.$context;
      const registered = new TRPCError({
        code: 'CONFLICT',
        message: 'Someone else registered this address. Ask whoever invited you to look into it.',
      });
      const linkSeconds = auth.options.emailVerification?.expiresIn ?? VERIFY_LINK_DEFAULT_SECONDS;
      // Signed in as the address's own account (e.g. Google only): that is the proof; no password.
      const session = !!ctx.sessionUser && ctx.sessionUser.id === row.account?.id;
      const password = () => {
        if (!input.password)
          throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in, or choose a password' });
        return input.password;
      };
      if (!session) password(); // before anything changes, the stray below included
      const { stray } = row;
      if (stray && !(await withDb((db) => releaseStray(db, stray.id, linkSeconds))))
        throw registered;
      // An account that already exists only signs in below: a password is set only on the one
      // made here, since whoever holds the link may not own the address's account.
      let userId: string;
      if (row.account) userId = row.account.id;
      else {
        const chosen = password();
        const made = await auth.internalAdapter
          .createUser({ email: invite.email, name: input.name, emailVerified: true })
          // Someone signed up with the address since it was checked: the email is unique.
          .catch(async (error: unknown) => {
            const raced = await withDb((db) =>
              db.query.user.findFirst({ where: eq(user.email, invite.email) }),
            );
            throw raced ? registered : error;
          });
        userId = made.id;
        await auth.internalAdapter
          .linkAccount({
            userId,
            providerId: 'credential',
            accountId: userId,
            password: await auth.password.hash(chosen),
          })
          // Without its password the account could never sign in: don't keep it.
          .catch(async (error: unknown) => {
            await auth.internalAdapter.deleteUser(made.id);
            throw error;
          });
      }
      let headers = ctx.c.req.raw.headers;
      let cookies: string[] = [];
      if (!session) {
        const signedIn = await ctx.c.var.auth.api.signInEmail({
          body: { email: invite.email, password: password() },
          asResponse: true,
        });
        if (!signedIn.ok)
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: 'This address already has an account: sign in to it, or use its password',
          });
        cookies = signedIn.headers.getSetCookie();
        headers = new Headers({ cookie: cookies.map((c: string) => c.split(';')[0]).join('; ') });
      }

      if (invite.status === 'pending')
        await ctx.c.var.auth.api
          .acceptInvitation({
            headers,
            body: { invitationId: invite.id },
          })
          .catch(toTrpc(ctx.c.var.auth));
      else {
        // The plugin marks an invite accepted before it adds the member, outside a transaction.
        const joinedAlready = await withDb((db) =>
          db.query.member.findFirst({
            where: and(eq(member.organizationId, business.id), eq(member.userId, userId)),
          }),
        );
        if (!joinedAlready)
          await ctx.c.var.auth.api.addMember({
            body: { organizationId: business.id, userId, role: invite.role ?? 'member' },
          });
      }
      const claim = row.handover;
      if (claim) {
        const taken = await withDb((db) =>
          takeOverMailbox(db, provider, {
            connectionId: claim.connectionId,
            organizationId: business.id,
            toUserId: userId,
          }),
        );
        // Lost the claim: fine if the winner was this same account (a retried accept).
        const mine = await withDb((db) =>
          db.query.connection.findFirst({
            where: and(eq(connection.id, claim.connectionId), eq(connection.userId, userId)),
          }),
        );
        if (!taken && !mine) throw gone;
      } else
        await provider.openMailbox({
          userId,
          address: invite.email,
          domain,
          name: input.name,
        });
      for (const cookie of cookies) ctx.c.header('Set-Cookie', cookie, { append: true });
      return { address: invite.email };
    }),
});
