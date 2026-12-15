/**
 * team.*: the business of the active mailbox, inviting people to it, and accepting an invite.
 * Members, roles and invitations are Better Auth's organization plugin (lib/teams), which
 * browsers can't call: each procedure here adds what the plugin doesn't check, then calls it.
 */
import { businessMailProvider, INVITE_PAGE_LIMIT, inviteOpen } from '../../lib/teams';
import { createRateLimiterMiddleware, privateProcedure, publicProcedure, router } from '../trpc';
import { getZeroAgent, getZeroDB, withDb } from '../../lib/server-utils';
import type { DB } from '../../db';
import type { Auth } from '../../lib/auth';
import { account, connection, invitation, member, organization, session, user } from '../../db/schema';
import { inviteEmail } from '../../lib/teams/invite-email';
import { findMailProvider } from '../../lib/mail-providers';
import { localPartSchema } from '../../lib/schemas';
import { and, eq, inArray, lt, ne, notExists } from 'drizzle-orm';
import { Ratelimit } from '@upstash/ratelimit';
import { APIError } from 'better-auth/api';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

/** Rethrows Better Auth's errors as tRPC's, so the app shows their message. */
const toTrpc = (error: unknown): never => {
  if (!(error instanceof APIError)) throw error;
  const code =
    error.status === 'FORBIDDEN' || error.status === 'UNAUTHORIZED' ? error.status : 'BAD_REQUEST';
  throw new TRPCError({ code, message: error.message });
};

const invitePageLimit = createRateLimiterMiddleware({
  limiter: Ratelimit.slidingWindow(INVITE_PAGE_LIMIT, '1m'),
  generatePrefix: () => 'ratelimit:team-invite-page',
});

/**
 * Who holds `address`. The mailbox is found by address, whoever holds it now (a removed
 * member's goes to an admin). Where sign-in needs a verified email, an account someone signed
 * up with first and never verified is `stray`: it never signed in, so an invite may take the
 * address over from it (releaseStray makes sure).
 */
const onAddress = async (db: DB, address: string, verifiedSignIn: boolean) => {
  const found = await db.query.user.findFirst({ where: eq(user.email, address) });
  const mailbox = await db.query.connection.findFirst({ where: eq(connection.email, address) });
  const stray = verifiedSignIn && found && !found.emailVerified ? found : undefined;
  return { account: stray ? undefined : found, mailbox, stray };
};

/** Whether sign-in needs a verified email, as auth is configured. */
const verifiedSignIn = async (auth: Auth) =>
  !!(await auth.$context).options.emailAndPassword?.requireEmailVerification;

/**
 * Deletes a stray account in one statement, only while it still holds nothing but its sign-up:
 * unverified, never signed in, no other login, mailbox or membership. Older than an hour, so its
 * verification link has expired and can't sign in to the invitee's account. False if it held more.
 */
const releaseStray = (id: string) =>
  withDb(async (db) => {
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000);
    const gone = await db
      .delete(user)
      .where(
        and(
          eq(user.id, id),
          eq(user.emailVerified, false),
          lt(user.createdAt, hourAgo),
          notExists(db.select().from(session).where(eq(session.userId, id))),
          notExists(
            db.select().from(account).where(and(eq(account.userId, id), ne(account.providerId, 'credential'))),
          ),
          notExists(db.select().from(connection).where(eq(connection.userId, id))),
          notExists(db.select().from(member).where(eq(member.userId, id))),
        ),
      )
      .returning({ id: user.id });
    return gone.length > 0;
  });

/** An invite with its business and inviter, if its address is on the business's domain. */
const findInvite = (id: string, auth: Auth) =>
  withDb(async (db) => {
    const [row] = await db
      .select({ invite: invitation, business: organization, inviter: user.name })
      .from(invitation)
      .innerJoin(organization, eq(organization.id, invitation.organizationId))
      .innerJoin(user, eq(user.id, invitation.inviterId))
      .where(eq(invitation.id, id));
    if (!row?.invite.email.endsWith(`@${row.business.slug}`)) return undefined;
    const held = await onAddress(db, row.invite.email, await verifiedSignIn(auth));
    return { ...row, ...held, open: inviteOpen(row.invite, held) };
  });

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
  /** The business on the active mailbox's domain, if the user belongs to it. */
  get: privateProcedure.query(async ({ ctx }) => {
    const mailbox = await (await getZeroDB(ctx.sessionUser.id)).findActiveConnection();
    const domain = mailbox?.email.split('@')[1];
    if (!domain) return null;
    // The plugin returns it only to members.
    const business = (await ctx.auth.api
      .getFullOrganization({ headers: ctx.c.req.raw.headers, query: { organizationSlug: domain } })
      .catch((error: unknown) => {
        if (error instanceof APIError) return null;
        throw error;
      })) as FullBusiness | null;
    if (!business) return null;
    const myRole = business.members.find((m) => m.userId === ctx.sessionUser.id)!.role;
    // The invite id is the link's secret, so only those who can invite see invites.
    const pending =
      myRole === 'member' ? [] : business.invitations.filter((i) => i.status === 'pending');
    // Where each invite went and the name typed for it: ours, so the plugin doesn't return them.
    const ours = pending.length
      ? await withDb((db) =>
          db
            .select({ id: invitation.id, sendTo: invitation.sendTo, name: invitation.name })
            .from(invitation)
            .where(inArray(invitation.id, pending.map((i) => i.id))),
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
    };
  }),

  /** Invites someone to `localPart@domain`, emailed from the inviter's own address there. */
  invite: privateProcedure
    .input(
      z.object({
        organizationId: z.string(),
        localPart: localPartSchema,
        name: z.string().trim().min(1).max(200),
        sendTo: z.string().trim().toLowerCase().email(),
        role: z.enum(['member', 'admin']),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { business, address, from } = await withDb(async (db) => {
        const business = await db.query.organization.findFirst({
          where: eq(organization.id, input.organizationId),
        });
        const me = await db.query.member.findFirst({
          where: and(eq(member.organizationId, input.organizationId), eq(member.userId, ctx.sessionUser.id)),
        });
        // Before the address check, so it tells nothing to people who can't invite.
        if (!business || !me || me.role === 'member') throw new TRPCError({ code: 'FORBIDDEN' });
        const address = `${input.localPart}@${business.slug}`;
        const taken = await onAddress(db, address, await verifiedSignIn(ctx.auth));
        if (taken.account || taken.mailbox) throw new TRPCError({ code: 'CONFLICT', message: 'This address is already taken' });
        // The inviter's own mailbox on this domain, hosted by the domain's provider.
        const from = (
          await db.query.connection.findMany({ where: eq(connection.userId, ctx.sessionUser.id) })
        ).find(
          (c) =>
            c.email.split('@')[1] === business.slug && c.providerId === businessMailProvider(business),
        );
        return { business, address, from };
      });
      if (input.sendTo === address)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Send the invite to an address they use today' });
      if (!from)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: `Invites are sent from your own address on ${business.slug}`,
        });

      // The plugin checks the caller may invite with this role; `resend` lets it invite again.
      const invite = await ctx.auth.api
        .createInvitation({
          headers: ctx.c.req.raw.headers,
          body: { organizationId: business.id, email: address, role: input.role, resend: true },
        })
        .catch(toTrpc);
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
      await (await getZeroAgent(from.id)).create(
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
   * their mailboxes on the domain moves to the admin who removed them, and they are signed out.
   */
  remove: privateProcedure
    .input(z.object({ organizationId: z.string(), memberId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const target = await findMember(input.organizationId, input.memberId);
      const { business, me, address } = await withDb(async (db) => ({
        business: await db.query.organization.findFirst({
          where: eq(organization.id, input.organizationId),
        }),
        me: await db.query.member.findFirst({
          where: and(eq(member.organizationId, input.organizationId), eq(member.userId, ctx.sessionUser.id)),
        }),
        address: (await db.query.user.findFirst({ where: eq(user.id, target.userId) }))?.email,
      }));
      if (!business) throw new TRPCError({ code: 'NOT_FOUND' });
      if (target.userId === ctx.sessionUser.id)
        throw new TRPCError({ code: 'BAD_REQUEST', message: "You can't remove yourself" });
      // Checked here too, because the handover runs first so a failed removal can be retried.
      if (!me || me.role === 'member' || target.role === 'owner')
        throw new TRPCError({ code: 'FORBIDDEN' });
      await withDb(async (db) => {
        const theirs = (
          await db.query.connection.findMany({ where: eq(connection.userId, target.userId) })
        ).filter((c) => c.email.split('@')[1] === business.slug);
        if (theirs.length)
          await db
            .update(connection)
            .set({ userId: ctx.sessionUser.id, updatedAt: new Date() })
            .where(inArray(connection.id, theirs.map((c) => c.id)));
        // Their default mailbox is the one that moved; some routes look mail up by it.
        await db.update(user).set({ defaultConnectionId: null }).where(eq(user.id, target.userId));
        // Their invite can't reopen once the mailbox is gone.
        if (address)
          await db
            .update(invitation)
            .set({ status: 'canceled' })
            .where(and(eq(invitation.organizationId, business.id), eq(invitation.email, address)));
      });
      await (await ctx.auth.$context).internalAdapter.deleteSessions(target.userId);
      await ctx.auth.api
        .removeMember({
          headers: ctx.c.req.raw.headers,
          body: { organizationId: business.id, memberIdOrEmail: target.id },
        })
        .catch(toTrpc);
    }),

  /** Makes a member an admin or back. The plugin checks the caller may (never the owner). */
  updateRole: privateProcedure
    .input(
      z.object({ organizationId: z.string(), memberId: z.string(), role: z.enum(['member', 'admin']) }),
    )
    .mutation(async ({ ctx, input }) => {
      const target = await findMember(input.organizationId, input.memberId);
      if (target.role === 'owner') throw new TRPCError({ code: 'FORBIDDEN' });
      await ctx.auth.api
        .updateMemberRole({ headers: ctx.c.req.raw.headers, body: input })
        .catch(toTrpc);
    }),

  /** Cancels an invite. The plugin checks the caller may, in the invite's own business. */
  cancelInvite: privateProcedure
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) => {
      await ctx.auth.api
        .cancelInvitation({ headers: ctx.c.req.raw.headers, body: { invitationId: input.id } })
        .catch(toTrpc);
    }),

  /** What the invite page shows. The id is the secret the invite email carries. */
  invitation: publicProcedure
    .use(invitePageLimit)
    .input(z.object({ id: z.string().min(1).max(64) }))
    .query(async ({ ctx, input }) => {
      const row = await findInvite(input.id, ctx.auth);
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
   * mailbox through the domain's mail provider and signs them in. Until the link expires, a
   * retry after a failure part way (account made, no mailbox yet) signs in with the password
   * chosen the first time and finishes the rest.
   */
  accept: publicProcedure
    .use(invitePageLimit)
    .input(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().trim().min(1).max(200),
        password: z.string().min(8).max(128),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const row = await findInvite(input.id, ctx.auth);
      const gone = new TRPCError({ code: 'NOT_FOUND', message: 'This invite has expired or was canceled' });
      if (!row?.open) throw gone;
      const { invite, business } = row;
      const provider = findMailProvider(businessMailProvider(business) ?? '');
      if (!provider?.openMailbox) throw new Error(`No mail provider opens mailboxes on ${business.slug}`);

      // Not public sign-up: the address has no mailbox yet, so nothing is mailed to it, and
      // opening the emailed link proves they hold the address the invite went to.
      const auth = await ctx.auth.$context;
      if (row.stray && !(await releaseStray(row.stray.id)))
        throw new TRPCError({
          code: 'CONFLICT',
          message: 'Someone else registered this address. Ask whoever invited you to look into it.',
        });
      const userId =
        row.account?.id ??
        (await auth.internalAdapter.createUser({
          email: invite.email,
          name: input.name,
          emailVerified: true,
        })).id;
      // A retry after the user was made but not its password finishes that too.
      if (!(await auth.internalAdapter.findAccounts(userId)).some((a) => a.providerId === 'credential'))
        await auth.internalAdapter.linkAccount({
          userId,
          providerId: 'credential',
          accountId: userId,
          password: await auth.password.hash(input.password),
        });
      const signedIn = await ctx.auth.api.signInEmail({
        body: { email: invite.email, password: input.password },
        asResponse: true,
      });
      if (!signedIn.ok)
        throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Use the password you chose when you first joined' });
      const cookies = signedIn.headers.getSetCookie();
      const { user: joined } = (await signedIn.json()) as { user: { id: string } };

      if (invite.status === 'pending')
        await ctx.auth.api
          .acceptInvitation({
            headers: new Headers({ cookie: cookies.map((c: string) => c.split(';')[0]).join('; ') }),
            body: { invitationId: invite.id },
          })
          .catch(toTrpc);
      else {
        // The plugin marks an invite accepted before it adds the member, outside a transaction.
        const joinedAlready = await withDb((db) =>
          db.query.member.findFirst({
            where: and(eq(member.organizationId, business.id), eq(member.userId, joined.id)),
          }),
        );
        if (!joinedAlready)
          await ctx.auth.api.addMember({
            body: { organizationId: business.id, userId: joined.id, role: invite.role ?? 'member' },
          });
      }
      await provider.openMailbox({
        userId: joined.id,
        address: invite.email,
        domain: business.slug,
        name: input.name,
      });
      for (const cookie of cookies) ctx.c.header('Set-Cookie', cookie, { append: true });
      return { address: invite.email };
    }),
});
