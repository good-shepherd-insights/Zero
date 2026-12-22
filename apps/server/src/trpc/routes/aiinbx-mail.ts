/**
 * Mailbox creation for AI Inbx (cold email). Every address on an AI Inbx domain already
 * sends and receives, so creating one needs no route: only the hosted mailbox.
 */
import { openHostedMailbox } from '../../lib/cloudflare-mail/open-mailbox';
import { MailboxTakenError } from '../../lib/cloudflare-mail/mailboxes';
import { domainSchema, localPartSchema } from '../../lib/schemas';
import { domainList } from '../../lib/cloudflare-mail/domains';
import { withDb, withFreshDb } from '../../lib/server-utils';
import { ReasonError } from '../../lib/error-reasons';
import { MailboxLimitError } from '../../lib/usage';
import { privateProcedure, router } from '../trpc';
import { memberBusiness } from '../../lib/teams';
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
      if (!aiInbxDomains().includes(input.domain)) throw new ReasonError('notAiInbxDomain');
      const userId = ctx.sessionUser.id;
      const address = `${input.localPart}@${input.domain}`;
      // Only those who run the business that owns the domain make addresses on it.
      const [business] = await withFreshDb((db) =>
        memberBusiness(db, { userId, email: address, roles: ['owner', 'admin'] }),
      );
      if (!business) throw new ReasonError('notDomainMember');
      return openHostedMailbox(withDb, env, {
        userId,
        address,
        domain: input.domain,
        name: input.name,
        providerId: 'aiinbx',
        // Outreach mailboxes are for sending; a product greeting would only clutter them.
        welcome: false,
      }).catch((error) => {
        if (error instanceof MailboxTakenError) throw new ReasonError(error.reason);
        if (error instanceof MailboxLimitError) throw new ReasonError('mailboxLimit');
        throw error;
      });
    }),
});
