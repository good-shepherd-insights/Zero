/**
 * Signup for mailboxes hosted on Cloudflare: domain setup (through the pluggable
 * DomainSetupProvider) and mailbox creation on a live domain.
 */
import { connectOrigin, domainList, domainSetup } from '../../lib/cloudflare-mail/domains';
import { openMailbox, openPendingMailbox } from '../../lib/cloudflare-mail/open-mailbox';
import { createRateLimiterMiddleware, privateProcedure, router } from '../trpc';
import { MailboxTakenError } from '../../lib/cloudflare-mail/mailboxes';
import { DEFAULT_MAIL_TYPE, MAIL_TYPES } from '../../lib/mail-types';
import { domainSchema, localPartSchema } from '../../lib/schemas';
import { findBusiness, memberBusiness } from '../../lib/teams';
import { practiceConfig } from '../../lib/practice/practice';
import { withDb, withFreshDb } from '../../lib/server-utils';
import { findMailProvider } from '../../lib/mail-providers';
import { ReasonError } from '../../lib/error-reasons';
import { MailboxLimitError } from '../../lib/usage';
import type { DB } from '../../db';
import { env } from '../../env';
import { z } from 'zod';

/** Who may open addresses on a domain: who runs its business, or before it has one, its owner. */
const controls = async (
  db: DB,
  status: { domain: string; ownerId: string | null },
  userId: string,
) =>
  (await findBusiness(db, status.domain))
    ? (await memberBusiness(db, { userId, email: `@${status.domain}`, roles: ['owner', 'admin'] }))
        .length > 0
    : status.ownerId === userId;

const visible = async (
  db: DB,
  status: Awaited<ReturnType<ReturnType<typeof domainSetup>['status']>>,
  userId: string,
) => {
  if (!status) return null;
  if (!status.shared && !(await controls(db, status, userId))) {
    // Someone else's pending claim is no claim: this user may start setup over it.
    if (status.state !== 'live') return null;
    throw new ReasonError('domainOwnedElsewhere');
  }
  return {
    domain: status.domain,
    state: status.state,
    records: status.records,
    shared: status.shared,
    since: status.since,
  };
};

const mailboxInput = z.object({
  localPart: localPartSchema,
  domain: domainSchema,
  name: z.string().trim().max(200).optional(),
});

/** A mailbox open, with its known refusals as reasons the client shows. */
const opening = async <T>(open: () => Promise<T>) => {
  try {
    return await open();
  } catch (error) {
    if (error instanceof MailboxTakenError) throw new ReasonError(error.reason);
    if (error instanceof MailboxLimitError) throw new ReasonError('mailboxLimit');
    throw error;
  }
};

export const cloudflareMailRouter = router({
  /** What the add-mailbox screen can offer: shared domains and hosted domain setup. */
  options: privateProcedure.query(() => ({
    sharedDomains: domainList(env.CLOUDFLARE_MAIL_SHARED_DOMAINS),
    // The client checks hosted setup's frame against this; null when hosted setup is off.
    domainSetupOrigin: connectOrigin(env),
    /** The tag on practice mail in a mailbox opened before its domain was live. */
    practiceLabel: practiceConfig.label,
  })),

  /**
   * Opens hosted domain setup (when the provider has it) for a mail type (default business mail);
   * the customer names the domain there, and the type's provider finishes it once it is live.
   */
  connectDomain: privateProcedure
    .use(createRateLimiterMiddleware('domain-connect'))
    .input(z.object({ mailType: z.string() }).optional())
    .mutation(({ input, ctx }) =>
      withDb(async (db) => {
        const setup = domainSetup(db, env);
        const type = input ? MAIL_TYPES.find((t) => t.id === input.mailType) : DEFAULT_MAIL_TYPE;
        const provider = type && findMailProvider(type.provider);
        if (
          !setup.begin ||
          !type ||
          !provider?.domainConnect ||
          provider.available?.(env) === false
        )
          throw new ReasonError('domainSetupUnavailable');
        const { id, email, name } = ctx.sessionUser;
        return setup.begin(
          { id, email, name },
          { mailType: type.id, reserved: provider.domainConnect.reserved },
        );
      }),
    ),

  startDomain: privateProcedure
    .input(z.object({ domain: domainSchema }))
    .mutation(({ input, ctx }) =>
      withDb(async (db) =>
        visible(
          db,
          await domainSetup(db, env).start(input.domain, ctx.sessionUser.id),
          ctx.sessionUser.id,
        ),
      ),
    ),

  /** The user's hosted domain setup still to finish, for the waiting screen; null if none. */
  pendingSetup: privateProcedure.query(({ ctx }) =>
    withDb(async (db) => (await domainSetup(db, env).pending?.(ctx.sessionUser.id)) ?? null),
  ),

  domainStatus: privateProcedure
    .input(z.object({ domain: domainSchema }))
    .query(({ input, ctx }) =>
      withDb(async (db) =>
        visible(db, await domainSetup(db, env).status(input.domain), ctx.sessionUser.id),
      ),
    ),

  createMailbox: privateProcedure.input(mailboxInput).mutation(async ({ input, ctx }) => {
    const userId = ctx.sessionUser.id;
    const status = await withFreshDb(async (db) =>
      visible(db, await domainSetup(db, env).status(input.domain), userId),
    );
    if (status?.state !== 'live') throw new ReasonError('domainNotLive');
    return opening(() =>
      openMailbox(withDb, env, {
        userId,
        address: `${input.localPart}@${status.domain}`,
        domain: status.domain,
        name: input.name,
      }),
    );
  }),

  /**
   * The mailbox picked at sign-up, opened while its domain still connects: practice mail only,
   * nothing in or out until the domain goes live. Not on a shared or live domain.
   */
  openPending: privateProcedure
    .input(
      mailboxInput.extend({
        /** What the owner confirmed about the business, for the practice mail. */
        business: z
          .object({
            name: z.string().trim().max(200),
            about: z.string().trim().max(500),
            address: z.string().trim().max(200),
          })
          .partial()
          .optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const userId = ctx.sessionUser.id;
      // Claims it pending, as startDomain does: a pending claim proves nothing and locks nobody out.
      const status = await withDb(async (db) =>
        visible(db, await domainSetup(db, env).start(input.domain, userId), userId),
      );
      if (!status || status.shared || status.state !== 'pending')
        throw new ReasonError('domainNotLive');
      return opening(() =>
        openPendingMailbox(withDb, env, {
          userId,
          address: `${input.localPart}@${status.domain}`,
          domain: status.domain,
          name: input.name,
          business: input.business,
        }),
      );
    }),
});
