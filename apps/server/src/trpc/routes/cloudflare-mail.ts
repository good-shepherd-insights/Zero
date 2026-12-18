/**
 * Signup for mailboxes hosted on Cloudflare: domain setup (through the pluggable
 * DomainSetupProvider) and mailbox creation on a live domain.
 */
import { connectOrigin, domainList, domainSetup } from '../../lib/cloudflare-mail/domains';
import { MailboxTakenError } from '../../lib/cloudflare-mail/mailboxes';
import { openMailbox } from '../../lib/cloudflare-mail/open-mailbox';
import { domainSchema, localPartSchema } from '../../lib/schemas';
import { MailboxLimitError } from '../../lib/usage';
import { privateProcedure, router } from '../trpc';
import { withDb } from '../../lib/server-utils';
import { TRPCError } from '@trpc/server';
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
    throw new TRPCError({ code: 'FORBIDDEN', message: 'This domain belongs to another account' });
  }
  return {
    domain: status.domain,
    state: status.state,
    records: status.records,
    shared: status.shared,
  };
};

export const cloudflareMailRouter = router({
  /** What the add-mailbox screen can offer: shared domains and hosted domain setup. */
  options: privateProcedure.query(() => ({
    sharedDomains: domainList(env.CLOUDFLARE_MAIL_SHARED_DOMAINS),
    // The client checks hosted setup's frame against this; null when hosted setup is off.
    domainSetupOrigin: connectOrigin(env),
  })),

  /** Opens hosted domain setup (when the provider has it); the customer names the domain there. */
  connectDomain: privateProcedure.mutation(({ ctx }) =>
    withDb(async (db) => {
      const setup = domainSetup(db, env);
      if (!setup.begin)
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'Domain setup is not available',
        });
      const { id, email, name } = ctx.sessionUser;
      return setup.begin({ id, email, name });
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

  createMailbox: privateProcedure
    .input(
      z.object({
        localPart: localPartSchema,
        domain: domainSchema,
        name: z.string().trim().max(200).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const userId = ctx.sessionUser.id;
      const status = await withDb(async (db) =>
        visible(await domainSetup(db, env).status(input.domain), userId),
      );
      if (status?.state !== 'live')
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'This domain is not set up yet',
        });
      try {
        return await openMailbox(withDb, env, {
          userId,
          address: `${input.localPart}@${status.domain}`,
          domain: status.domain,
          name: input.name,
        });
      } catch (error) {
        if (error instanceof MailboxTakenError)
          throw new TRPCError({ code: 'CONFLICT', message: error.message });
        if (error instanceof MailboxLimitError)
          throw new TRPCError({ code: 'FORBIDDEN', message: error.message });
        throw error;
      }
    }),
});
