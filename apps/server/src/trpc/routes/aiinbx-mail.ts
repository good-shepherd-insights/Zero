/**
 * Mailbox creation for AI Inbx (cold email). Every address on an AI Inbx domain already
 * sends and receives, so creating one needs no route: only the hosted mailbox.
 */
import { openHostedMailbox } from '../../lib/cloudflare-mail/open-mailbox';
import { MailboxTakenError } from '../../lib/cloudflare-mail/mailboxes';
import { domainSchema, localPartSchema } from '../../lib/schemas';
import { domainList } from '../../lib/cloudflare-mail/domains';
import { MailboxLimitError } from '../../lib/usage';
import { privateProcedure, router } from '../trpc';
import { memberBusiness } from '../../lib/teams';
import { withDb } from '../../lib/server-utils';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

/** Operator-configured AI Inbx domains (comma-separated), e.g. the workspace's `<slug>.aiinbx.app`. */
const aiInbxDomains = () => domainList(env.AIINBX_MAIL_DOMAINS);

export const aiInbxMailRouter = router({
  createMailbox: privateProcedure
    .input(
      z.object({
        localPart: localPartSchema,
        domain: domainSchema,
        name: z.string().trim().max(200).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      if (!aiInbxDomains().includes(input.domain))
        throw new TRPCError({ code: 'BAD_REQUEST', message: 'Not an AI Inbx domain' });
      const userId = ctx.sessionUser.id;
      const address = `${input.localPart}@${input.domain}`;
      // Only members of the business that owns the domain make addresses on it.
      const [business] = await withDb((db) => memberBusiness(db, { userId, email: address }));
      if (!business)
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Only members of the business that owns this domain can create addresses on it',
        });
      return openHostedMailbox(withDb, env, {
        userId,
        address,
        domain: input.domain,
        name: input.name,
        providerId: 'aiinbx',
        // Outreach mailboxes are for sending; a product greeting would only clutter them.
        welcome: false,
      }).catch((error) => {
        if (error instanceof MailboxTakenError)
          throw new TRPCError({ code: 'CONFLICT', message: error.message });
        if (error instanceof MailboxLimitError)
          throw new TRPCError({ code: 'FORBIDDEN', message: error.message });
        throw error;
      });
    }),
});
