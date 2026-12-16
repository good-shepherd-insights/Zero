/**
 * Signup for mailboxes hosted on Cloudflare: domain setup (through the pluggable
 * DomainSetupProvider) and mailbox creation on a live domain.
 */
import { domainSetup, normalizeDomain } from '../../lib/cloudflare-mail/domains';
import { authProviders, isProviderEnabled } from '../../lib/auth-providers';
import { MailboxTakenError } from '../../lib/cloudflare-mail/mailboxes';
import { openMailbox } from '../../lib/cloudflare-mail/open-mailbox';
import { localPartSchema } from '../../lib/schemas';
import { MailboxLimitError } from '../../lib/usage';
import { privateProcedure, router } from '../trpc';
import { withDb } from '../../lib/server-utils';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Invalid domain');

const visible = (
  status: Awaited<ReturnType<ReturnType<typeof domainSetup>['status']>>,
  userId: string,
) => {
  if (!status) return null;
  if (!status.shared && status.ownerId !== userId)
    throw new TRPCError({ code: 'FORBIDDEN', message: 'This domain belongs to another account' });
  return {
    domain: status.domain,
    state: status.state,
    records: status.records,
    shared: status.shared,
  };
};

export const cloudflareMailRouter = router({
  /** What the add-mailbox screen can offer: shared domains and enabled OAuth mailboxes. */
  options: privateProcedure.query(() => {
    // The env's text settings: the shape the auth provider helpers read.
    const stringVars = Object.fromEntries(
      Object.entries(env).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
    return {
      sharedDomains: (env.CLOUDFLARE_MAIL_SHARED_DOMAINS ?? '')
        .split(',')
        .map(normalizeDomain)
        .filter(Boolean),
      hostedDomainSetup: !!(env.CONNECT_URL && env.CONNECT_API_KEY),
      oauthProviders: authProviders(stringVars)
        .filter((provider) => isProviderEnabled(provider, stringVars))
        .map((provider) => provider.id),
    };
  }),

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
