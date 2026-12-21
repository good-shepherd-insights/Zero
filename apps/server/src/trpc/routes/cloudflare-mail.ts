/**
 * Signup for mailboxes hosted on Cloudflare: domain setup (through the pluggable
 * DomainSetupProvider) and mailbox creation on a live domain.
 */
import {
  connectOrigin,
  domainList,
  domainSetup,
  switchesMail,
} from '../../lib/cloudflare-mail/domains';
import { openMailbox, openPendingMailbox } from '../../lib/cloudflare-mail/open-mailbox';
import { MailboxTakenError } from '../../lib/cloudflare-mail/mailboxes';
import { domainSchema, localPartSchema } from '../../lib/schemas';
import { practiceConfig } from '../../lib/practice/practice';
import { ReasonError } from '../../lib/error-reasons';
import { MailboxLimitError } from '../../lib/usage';
import { privateProcedure, router } from '../trpc';
import { withDb } from '../../lib/server-utils';
import { env } from '../../env';
import { z } from 'zod';

const visible = (
  status: Awaited<ReturnType<ReturnType<typeof domainSetup>['status']>>,
  userId: string,
) => {
  if (!status) return null;
  if (!status.shared && status.ownerId !== userId) {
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
    /** Setup can take a domain's mail from the server it uses now, once the owner confirms. */
    switchesMail: switchesMail(env),
  })),

  /** Opens hosted domain setup (when the provider has it); the customer names the domain there. */
  connectDomain: privateProcedure
    .input(z.object({ switchMail: z.literal(true).optional() }).optional())
    .mutation(({ ctx, input }) =>
      withDb(async (db) => {
        const setup = domainSetup(db, env);
        if (!setup.begin) throw new ReasonError('domainSetupUnavailable');
        const { id, email, name } = ctx.sessionUser;
        // Consent is passed on only where setup can act on it.
        const consent =
          input?.switchMail && switchesMail(env) ? { switchMail: true as const } : undefined;
        return setup.begin({ id, email, name }, consent);
      }),
    ),

  startDomain: privateProcedure
    .input(z.object({ domain: domainSchema }))
    .mutation(({ input, ctx }) =>
      withDb(async (db) =>
        visible(
          await domainSetup(db, env).start(input.domain, ctx.sessionUser.id),
          ctx.sessionUser.id,
        ),
      ),
    ),

  domainStatus: privateProcedure
    .input(z.object({ domain: domainSchema }))
    .query(({ input, ctx }) =>
      withDb(async (db) =>
        visible(await domainSetup(db, env).status(input.domain), ctx.sessionUser.id),
      ),
    ),

  createMailbox: privateProcedure.input(mailboxInput).mutation(async ({ input, ctx }) => {
    const userId = ctx.sessionUser.id;
    const status = await withDb(async (db) =>
      visible(await domainSetup(db, env).status(input.domain), userId),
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
        visible(await domainSetup(db, env).start(input.domain, userId), userId),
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
