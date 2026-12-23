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
  inviteOpen,
  lockBusinesses,
  MANAGERS,
  memberBusiness,
  organizationSignatures,
  pausedMailboxes,
  takeOverMailbox,
} from '../../lib/teams';
import {
  findLogin,
  grantRole,
  makeLogin,
  LoginTaken,
  PasswordRequired,
  setRole,
  ZITADEL,
  ZitadelRejected,
  zitadelConfig,
  zitadelOrgOf,
} from '../../lib/zitadel';
import {
  account,
  connection,
  handover,
  invitation,
  member,
  organization,
  user,
} from '../../db/schema';
import { createRateLimiterMiddleware, privateProcedure, publicProcedure, router } from '../trpc';
import { findOpenConnection, getZeroAgent, withDb, withFreshDb } from '../../lib/server-utils';
import { businessProviders, findMailProvider, mailProviders } from '../../lib/mail-providers';
import { isExtraAddress } from '../../lib/cloudflare-mail/extra-addresses';
import { dropChatArchive, handOverMailboxes } from '../../lib/teams/leave';
import { cleanSignature } from '../../lib/sanitize-tip-tap-html';
import { pauseRule } from '../../lib/cloudflare-mail/mailboxes';
import { moveWithoutChats } from '../../lib/chat-attachments';
import { inviteEmail } from '../../lib/teams/invite-email';
import { profilesPassed } from '../../lib/mailbox-profile';
import { and, asc, eq, inArray, lt } from 'drizzle-orm';
import { ReasonError } from '../../lib/error-reasons';
import { localPartSchema } from '../../lib/schemas';
import { logError } from '../../lib/log-error';
import { poolReport } from '../../lib/usage';
import { notHeld } from '../../lib/outbox';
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
    // Better Auth 1.7 keeps each code as { code, message }; plugin codes come through untyped.
    const known = Object.values(auth.$ERROR_CODES).some(
      (entry) =>
        typeof entry === 'object' &&
        entry !== null &&
        'message' in entry &&
        entry.message === error.message,
    );
    throw new ReasonError('accountRefused', {
      code,
      detail: known ? error.message : undefined,
      cause: error,
    });
  };

const invitePageLimit = createRateLimiterMiddleware('team-invite-page');

/**
 * Who holds `address`. The mailbox is found by address, whoever holds it now; a removed
 * member's is held by an admin as a `handover`, which the next person invited takes over.
 */
const onAddress = async (db: DB, address: string) => {
  const [found, mailbox] = await Promise.all([
    db.query.user.findFirst({ where: eq(user.email, address) }),
    db.query.connection.findFirst({ where: eq(connection.email, address) }),
  ]);
  const held =
    mailbox &&
    (await db.query.handover.findFirst({ where: eq(handover.connectionId, mailbox.id) }));
  return {
    account: found,
    mailbox: held ? undefined : mailbox,
    handover: held || undefined,
  };
};

/** An invite with its business and inviter, if its address is on one of the business's domains. */
const findInvite = (id: string) =>
  withFreshDb(async (db) => {
    const [row] = await db
      .select({ invite: invitation, business: organization, inviter: user.name })
      .from(invitation)
      .innerJoin(organization, eq(organization.id, invitation.organizationId))
      // An invite outlives its sender's account.
      .leftJoin(user, eq(user.id, invitation.inviterId))
      .where(eq(invitation.id, id));
    if (!row) return undefined;
    const domain = row.invite.email.split('@')[1] ?? '';
    const at = await findBusiness(db, domain);
    if (at?.business.id !== row.business.id) return undefined;
    const held = await onAddress(db, row.invite.email);
    const extra = await isExtraAddress(db, row.invite.email.toLowerCase());
    return {
      ...row,
      ...held,
      domain,
      mailProvider: at.mailProvider,
      open: !extra && inviteOpen(row.invite, held),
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
  if (!business || !me || !MANAGERS.includes(me.role)) throw new TRPCError({ code: 'FORBIDDEN' });
  return { ...business, callerRole: me.role };
};

/** Making, changing or removing an admin is the owner's alone: admins manage members only. */
const ownerOnly = (business: { callerRole: string }) => {
  if (business.callerRole !== 'owner') throw new ReasonError('ownerOnlyChangesAdmin');
};

/** A member of the business, so a member id from one business can't act on another. */
const findMember = (organizationId: string, memberId: string) =>
  withFreshDb(async (db) => {
    const found = await db.query.member.findFirst({
      where: and(eq(member.id, memberId), eq(member.organizationId, organizationId)),
    });
    if (!found) throw new TRPCError({ code: 'NOT_FOUND' });
    return found;
  });

export const teamRouter = router({
  /** The business that owns the active mailbox's domain, if the user belongs to it. */
  get: privateProcedure.query(async ({ ctx }) => {
    const mailbox = await findOpenConnection(ctx.sessionUser.id);
    const domain = mailbox?.email.split('@')[1];
    const at = domain && (await withDb((db) => findBusiness(db, domain)));
    if (!at) return null;
    // The plugin returns it only to members.
    const business = await ctx.c.var.auth.api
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
    // Only those who can turn sending back on see whose is paused. Uncached: they just did.
    const paused = MANAGERS.includes(myRole)
      ? await withFreshDb((db) => pausedMailboxes(db, business.id, businessProviders))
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
        pausedMailboxes: paused.filter((p) => p.userId === m.userId).map((p) => p.connectionId),
      })),
      /** What paused them; absent when nobody is, or the caller can't turn sending back on. */
      paused: paused.length ? pauseRule() : undefined,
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

  /** The signature of each organization the person's mailboxes belong to, by mailbox. */
  signatures: privateProcedure.query(async ({ ctx }) =>
    (
      await withFreshDb((db) =>
        organizationSignatures(db, eq(connection.userId, ctx.sessionUser.id)),
      )
    ).map(({ role, ...signature }) => ({ ...signature, canEdit: MANAGERS.includes(role) })),
  ),

  /** Sets the signature under all mail from the organization's mailboxes; an empty one is none. */
  setSignature: privateProcedure
    .input(z.object({ organizationId: z.string(), html: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const html = cleanSignature(input.html);
      const blank = !html.includes('<img') && !html.replace(/<[^>]*>|&nbsp;/g, '').trim();
      await withFreshDb(async (db) => {
        const { id } = await findAdminBusiness(db, input.organizationId, ctx.sessionUser.id);
        await db
          .update(organization)
          .set({ signature: blank ? null : html })
          .where(eq(organization.id, id));
      });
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
      const { business, address, mine } = await withFreshDb(async (db) => {
        // Before the address check, so it tells nothing to people who can't invite.
        const business = await findAdminBusiness(db, input.organizationId, ctx.sessionUser.id);
        if (input.role === 'admin') ownerOnly(business);
        const at = await findBusiness(db, input.domain);
        if (at?.business.id !== business.id) throw new ReasonError('domainNotBusiness');
        const address = `${input.localPart}@${input.domain}`;
        const taken = await onAddress(db, address);
        if (taken.account || taken.mailbox || (await isExtraAddress(db, address)))
          throw new ReasonError('addressTaken');
        // The inviter's own mailboxes on this domain, hosted by the domain's provider, oldest first.
        const mine = (
          await db.query.connection.findMany({
            where: eq(connection.userId, ctx.sessionUser.id),
            orderBy: asc(connection.createdAt),
          })
        ).filter(
          (c) =>
            c.email.toLowerCase().split('@')[1] === input.domain &&
            c.providerId === at.mailProvider,
        );
        return { business, address, mine };
      });
      if (input.sendTo === address) throw new ReasonError('inviteNeedsCurrentAddress');
      if (!mine.length)
        throw new ReasonError('inviteFromOwnAddress', { params: { domain: input.domain } });
      // The one the inviter has open, when it is one of these; else the one opened first there.
      const open = await findOpenConnection(ctx.sessionUser.id);
      const from = mine.find((c) => c.id === open?.id) ?? mine[0]!;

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
      const agent = await getZeroAgent(from.id);
      const sent = await agent.create(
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
      notHeld(sent);
      return { id: invite.id };
    }),

  /**
   * Removes someone from the business. Like a workspace handover, their mail is kept: each of
   * their mailboxes on its domains moves to the admin who removed them, and they are signed out.
   * Their Zitadel role goes too, or their next sign-in would make them a member again.
   */
  remove: privateProcedure
    .input(z.object({ organizationId: z.string(), memberId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const target = await findMember(input.organizationId, input.memberId);
      if (target.userId === ctx.sessionUser.id) throw new ReasonError('cannotRemoveSelf');
      // Checked here too, because the handover runs first so a failed removal can be retried.
      if (target.role === 'owner') throw new TRPCError({ code: 'FORBIDDEN' });
      const business = await withFreshDb((db) =>
        findAdminBusiness(db, input.organizationId, ctx.sessionUser.id),
      );
      // Admins remove members; only the owner removes an admin and takes their mailboxes.
      if (target.role !== 'member') ownerOnly(business);
      const moved = await withDb((db) =>
        handOverMailboxes(
          db,
          {
            organizationId: business.id,
            userId: target.userId,
            adminId: ctx.sessionUser.id,
            handoverId: `removal-${target.id}`,
          },
          async (tx) => {
            // Not by the plugin: it would run outside this transaction. With the role checked above,
            // so a member just made an admin stays.
            const [gone] = await tx
              .delete(member)
              .where(and(eq(member.id, target.id), eq(member.role, target.role)))
              .returning({ id: member.id });
            if (!gone) return false;
            // Both before the commit: a failure keeps them in the business, so it can be retried.
            await setRole(tx, zitadelConfig(env), env.ZITADEL_SERVICE_TOKEN, {
              userId: target.userId,
              organizationId: business.id,
              role: null,
            });
            await (await ctx.c.var.auth.$context).internalAdapter.deleteUserSessions(target.userId);
            return true;
          },
        ),
      );
      if (!moved) throw new TRPCError({ code: 'CONFLICT' });
      // They are out already, so a provider's failure is logged, never shown as a failed removal.
      const left = {
        userId: target.userId,
        organizationId: business.id,
        removedBy: ctx.sessionUser.id,
      };
      let renews = false;
      for (const provider of mailProviders)
        if (provider.memberLeft)
          renews =
            !(await provider.memberLeft(left).catch((error) => {
              logError('member left', error, undefined, { id: provider.id, level: 'warn' });
              return false;
            })) || renews;
      return { renews };
    }),

  /**
   * Frees a removed member's address so it can be invited again: deletes the account removed
   * with it, which holds no mail once its mailbox moved to an admin. The next person invited to
   * the address takes the mailbox over.
   */
  release: privateProcedure
    .input(z.object({ organizationId: z.string(), connectionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const removed = await withFreshDb(async (db) => {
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
          throw new ReasonError('accountKept');
        return held.removedUserId;
      });
      if (removed) await dropChatArchive(removed);
    }),

  /**
   * Lets a suspended hosted mailbox send again, with a clean problem count. Only an admin of the
   * business that holds the mailbox may: its holder can't lift its own suspension. False when it
   * was not suspended.
   */
  reactivateMailbox: privateProcedure
    .input(z.object({ connectionId: z.string() }))
    .mutation(async ({ ctx, input }) => {
      const reactivate = await withFreshDb(async (db) => {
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
        return reactivate;
      });
      return reactivate(input.connectionId);
    }),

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
      // Not by the plugin: it would run outside this transaction, whose lock makes a sign-in wait
      // rather than bring the old role back.
      await withFreshDb(async (tx) => {
        await lockBusinesses(tx, [input.organizationId]);
        const business = await findAdminBusiness(tx, input.organizationId, ctx.sessionUser.id);
        if (target.role !== 'member' || input.role !== 'member') ownerOnly(business);
        const [changed] = await tx
          .update(member)
          .set({ role: input.role })
          .where(and(eq(member.id, target.id), eq(member.role, target.role)))
          .returning({ id: member.id });
        if (!changed) throw new TRPCError({ code: 'CONFLICT' });
        // Before the commit: if it fails nothing has changed here, and a retry finishes it.
        await setRole(tx, zitadelConfig(env), env.ZITADEL_SERVICE_TOKEN, {
          userId: target.userId,
          organizationId: business.id,
          role: input.role,
        });
      });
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

  /**
   * What the invite page shows. The id is the secret the invite email carries. hasLogin (an open
   * invite only): the invitee already has their login, so joining asks for no password.
   */
  invitation: publicProcedure
    .use(invitePageLimit)
    .input(z.object({ id: z.string().min(1).max(64) }))
    .query(async ({ input }) => {
      const row = await findInvite(input.id);
      if (!row) return null;
      const email = row.invite.sendTo;
      const hasLogin =
        row.open && !!email
          ? !!(await findLogin(zitadelConfig(env), env.ZITADEL_SERVICE_TOKEN, {
              orgId: await withDb((db) => zitadelOrgOf(db, row.business.id)),
              username: row.invite.email,
              email,
            }))
          : false;
      return {
        address: row.invite.email,
        name: row.invite.name,
        business: row.business.name,
        // The business stands in for a sender whose account is gone.
        inviter: row.inviter ?? row.business.name,
        open: row.open,
        hasLogin,
      };
    }),

  /**
   * Joins: makes the invitee's Zitadel login (in the business's Zitadel organization, with the
   * invite's role; someone invited back keeps the login they had, and its password) and its 0mail
   * account, then opens their mailbox through the domain's mail provider. They then sign in with
   * Zitadel; the role becomes their membership there. Each step finds what a retry after a failure
   * part way already made.
   */
  accept: publicProcedure
    .use(invitePageLimit)
    .input(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().trim().min(1).max(200),
        // Their Zitadel password; Zitadel's own policy decides what it accepts. Left out by
        // someone who already has their login; none is made without it.
        password: z.string().min(1).max(128).optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const row = await findInvite(input.id);
      const gone = new ReasonError('inviteGone');
      if (!row?.open) throw gone;
      const { invite, business, domain } = row;
      const provider = findMailProvider(row.mailProvider);
      if (!provider?.openMailbox) throw new Error(`No mail provider opens mailboxes on ${domain}`);

      // They sign in with their new address; the login's email is the one the invite went to,
      // since the new address has no mailbox yet.
      const email = invite.sendTo;
      if (!email) throw gone;
      const orgId = await withDb((db) => zitadelOrgOf(db, business.id));
      const zitadel = zitadelConfig(env);
      const person = {
        id: invite.id,
        orgId,
        username: invite.email,
        email,
        name: input.name,
        password: input.password,
      };
      // Someone with their login (a retry, or invited back) keeps it, its password included.
      const found = await findLogin(zitadel, env.ZITADEL_SERVICE_TOKEN, person);
      // A new login's account takes this email: refused before Zitadel makes anything.
      if (
        !found &&
        (await withFreshDb((db) =>
          db.query.user.findFirst({ columns: { id: true }, where: eq(user.email, email) }),
        ))
      )
        throw new ReasonError('inviteEmailHasAccount');
      const login =
        found ??
        (await makeLogin(zitadel, env.ZITADEL_SERVICE_TOKEN, person).catch((error: unknown) => {
          if (error instanceof LoginTaken) throw new ReasonError('inviteAddressRegistered');
          if (error instanceof PasswordRequired) throw new ReasonError('passwordRequired');
          throw error instanceof ZitadelRejected
            ? new ReasonError('passwordRejected', { detail: error.message })
            : error;
        }));
      // The 0mail account the Zitadel login signs in to, and whether it is in the business already.
      const linked = await withFreshDb(async (db) => {
        const [found] = await db
          .select({ userId: account.userId, memberId: member.id })
          .from(account)
          .leftJoin(
            member,
            and(eq(member.userId, account.userId), eq(member.organizationId, business.id)),
          )
          .where(and(eq(account.providerId, ZITADEL), eq(account.accountId, login)));
        return found;
      });
      // An invite brings people in; someone already in keeps the role they have.
      if (!linked?.memberId)
        await grantRole(zitadelConfig(env), env.ZITADEL_SERVICE_TOKEN, {
          login,
          orgId,
          role: invite.role === 'admin' ? 'admin' : 'member',
        });
      let userId = linked?.userId;
      if (!userId) {
        const auth = await ctx.c.var.auth.$context;
        const made = await auth.internalAdapter
          .createUser({ email, name: input.name, emailVerified: true }, { method: 'admin' })
          // Last guard: two joins at the same moment.
          .catch(() => {
            throw new ReasonError('inviteAddressRegistered');
          });
        await auth.internalAdapter.linkAccount({
          userId: made.id,
          providerId: ZITADEL,
          accountId: login,
        });
        userId = made.id;
      }
      const claim = row.handover;
      if (claim) {
        // The admin holding it keeps their chats, out of the new member's reach.
        const holder = await withFreshDb((db) =>
          db.query.connection.findFirst({ where: eq(connection.id, claim.connectionId) }),
        );
        if (!holder) throw gone;
        const take = () =>
          withDb((db) =>
            takeOverMailbox(db, provider, {
              connectionId: claim.connectionId,
              organizationId: business.id,
              fromUserId: holder.userId,
              toUserId: userId,
            }),
          );
        const taken =
          holder.userId !== userId
            ? await moveWithoutChats(
                {
                  connectionIds: [claim.connectionId],
                  userId: holder.userId,
                  name: `takeover-${invite.id}`,
                },
                take,
              )
            : await take();
        if (taken) await profilesPassed([claim.connectionId]);
        // Lost the claim: fine if the winner was this same account (a retried accept).
        const mine = await withFreshDb((db) =>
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
      // Last, so a retry after a failure above still finds the invite open.
      await withDb((db) =>
        db.update(invitation).set({ status: 'accepted' }).where(eq(invitation.id, invite.id)),
      );
      return { address: invite.email };
    }),
});
