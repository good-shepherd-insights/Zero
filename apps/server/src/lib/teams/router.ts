/**
 * team.*: the business of the active mailbox, inviting people to it, and accepting an invite.
 * Role changes and cancelling invites need nothing extra, so the app calls the organization
 * plugin for those directly.
 */
import { connection, invitation, member, organization, user } from '../../db/schema';
import {
  createRateLimiterMiddleware,
  privateProcedure,
  publicProcedure,
  router,
} from '../../trpc/trpc';
import { escapeXml } from '../../thread-workflow-utils/workflow-utils';
import { getZeroAgent, getZeroDB, withDb } from '../server-utils';
import { and, asc, desc, eq, like, ne } from 'drizzle-orm';
import { businessMailProvider, findBusiness } from '.';
import { findMailProvider } from '../mail-providers';
import { Ratelimit } from '@upstash/ratelimit';
import { localPartSchema } from '../schemas';
import { APIError } from 'better-auth/api';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

/** Better Auth's errors as tRPC's, so the app shows their message. */
const toTrpc = (error: unknown): never => {
  if (!(error instanceof APIError)) throw error;
  const code = error.status === 'FORBIDDEN' || error.status === 'UNAUTHORIZED' ? error.status : 'BAD_REQUEST';
  throw new TRPCError({ code, message: error.message });
};

/** Anonymous invite pages: limited per IP. */
const inviteLimit = createRateLimiterMiddleware({
  limiter: Ratelimit.slidingWindow(20, '1m'),
  generatePrefix: () => 'ratelimit:team-invite-page',
});

const findInvite = (id: string) =>
  withDb(async (db) => {
    const [row] = await db
      .select({ invite: invitation, business: organization, inviter: user.name })
      .from(invitation)
      .innerJoin(organization, eq(organization.id, invitation.organizationId))
      .innerJoin(user, eq(user.id, invitation.inviterId))
      .where(eq(invitation.id, id));
    return row;
  });

const isOpen = (invite: { status: string; expiresAt: Date }) =>
  invite.status === 'pending' && invite.expiresAt > new Date();

export const teamRouter = router({
  /** The business on the active mailbox's domain, if the user belongs to it. */
  get: privateProcedure.query(async ({ ctx }) => {
    const mailbox = await (await getZeroDB(ctx.sessionUser.id)).findActiveConnection();
    const domain = mailbox?.email.split('@')[1];
    if (!domain) return null;
    return withDb(async (db) => {
      const business = await findBusiness(db, domain);
      if (!business) return null;
      const members = await db
        .select({ id: member.id, role: member.role, userId: user.id, name: user.name, email: user.email })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(eq(member.organizationId, business.id))
        .orderBy(asc(member.createdAt));
      const me = members.find((m) => m.userId === ctx.sessionUser.id);
      if (!me) return null;
      const invites = await db
        .select({
          id: invitation.id,
          email: invitation.email,
          name: invitation.name,
          sendTo: invitation.sendTo,
          role: invitation.role,
          expiresAt: invitation.expiresAt,
        })
        .from(invitation)
        .where(and(eq(invitation.organizationId, business.id), eq(invitation.status, 'pending')))
        .orderBy(desc(invitation.expiresAt));
      return { id: business.id, name: business.name, domain, myRole: me.role, members, invites };
    });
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
        if (!business) throw new TRPCError({ code: 'NOT_FOUND' });
        const address = `${input.localPart}@${business.slug}`;
        const taken =
          (await db.query.user.findFirst({ where: eq(user.email, address) })) ??
          (await db.query.connection.findFirst({ where: eq(connection.email, address) }));
        if (taken) throw new TRPCError({ code: 'CONFLICT', message: 'This address is already taken' });
        const from = await db.query.connection.findFirst({
          where: and(
            eq(connection.userId, ctx.sessionUser.id),
            like(connection.email, `%@${business.slug}`),
          ),
        });
        return { business, address, from };
      });
      if (input.sendTo === address)
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Send the invite to an address they use today' });
      if (!from)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: `Invites are sent from your own address on ${business.slug}`,
        });

      // The plugin checks the caller may invite with this role; `resend` replaces a pending invite.
      const invite = await ctx.auth.api
        .createInvitation({
          headers: ctx.c.req.raw.headers,
          body: { organizationId: business.id, email: address, role: input.role, resend: true },
        })
        .catch(toTrpc);
      await withDb((db) =>
        Promise.all([
          db.update(invitation).set({ sendTo: input.sendTo, name: input.name }).where(eq(invitation.id, invite.id)),
          db
            .update(invitation)
            .set({ status: 'canceled' })
            .where(
              and(
                eq(invitation.organizationId, business.id),
                eq(invitation.email, address),
                eq(invitation.status, 'pending'),
                ne(invitation.id, invite.id),
              ),
            ),
        ]),
      );

      const inviter = escapeXml(ctx.sessionUser.name || ctx.sessionUser.email);
      const link = `${env.VITE_PUBLIC_APP_URL}/invite/${invite.id}`;
      const until = new Date(invite.expiresAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric' });
      await (await getZeroAgent(from.id)).create({
        to: [{ email: input.sendTo, name: input.name }],
        subject: `${ctx.sessionUser.name || ctx.sessionUser.email} invited you to ${business.name}`,
        message: [
          `<p>Hi ${escapeXml(input.name.split(' ')[0]!)}, ${inviter} set up an address for you:</p>`,
          `<p><strong>${address}</strong></p>`,
          `<p>Accept the invite to choose a password and open your inbox.</p>`,
          `<p><a href="${link}">Accept invite</a></p>`,
          `<p>This link works until ${until}. If you weren't expecting this, you can ignore it and nothing will be set up.</p>`,
        ].join(''),
        attachments: [],
        headers: {},
      });
      return { id: invite.id };
    }),

  /** What the invite page shows. The id is the secret the invite email carries. */
  invitation: publicProcedure
    .use(inviteLimit)
    .input(z.object({ id: z.string().min(1).max(64) }))
    .query(async ({ input }) => {
      const row = await findInvite(input.id);
      if (!row) return null;
      return {
        address: row.invite.email,
        name: row.invite.name,
        business: row.business.name,
        inviter: row.inviter,
        open: isOpen(row.invite),
      };
    }),

  /**
   * Joins: creates the invitee's account on their new address, accepts the invite, opens their
   * mailbox through the domain's mail provider and signs them in. A retry after a failure part
   * way signs in with the password chosen the first time and finishes the rest.
   */
  accept: publicProcedure
    .use(inviteLimit)
    .input(
      z.object({
        id: z.string().min(1).max(64),
        name: z.string().trim().min(1).max(200),
        password: z.string().min(8).max(128),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const row = await findInvite(input.id);
      if (!row || !(isOpen(row.invite) || row.invite.status === 'accepted'))
        throw new TRPCError({ code: 'NOT_FOUND', message: 'This invite has expired or was canceled' });
      const { invite, business } = row;
      const provider = findMailProvider(businessMailProvider(business) ?? '');
      if (!provider?.openMailbox) throw new Error(`No mail provider opens mailboxes on ${business.slug}`);

      const existing = await withDb((db) => db.query.user.findFirst({ where: eq(user.email, invite.email) }));
      if (!existing) {
        if (invite.status !== 'pending') throw new TRPCError({ code: 'NOT_FOUND' });
        const created = await ctx.auth.api
          .signUpEmail({ body: { email: invite.email, password: input.password, name: input.name } })
          .catch(toTrpc);
        // Opening the emailed link proves they hold the address the invite went to.
        await withDb((db) => db.update(user).set({ emailVerified: true }).where(eq(user.id, created.user.id)));
      }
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
      const opened = await withDb((db) =>
        db.query.connection.findFirst({
          where: and(eq(connection.userId, joined.id), eq(connection.email, invite.email)),
        }),
      );
      if (!opened) await provider.openMailbox({ userId: joined.id, address: invite.email, name: input.name });
      for (const cookie of cookies) ctx.c.header('Set-Cookie', cookie, { append: true });
      return { address: invite.email };
    }),
});
