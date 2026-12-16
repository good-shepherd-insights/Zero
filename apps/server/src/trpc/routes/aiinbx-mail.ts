/**
 * Mailbox creation for AI Inbx (cold email). Every address on an AI Inbx domain already
 * sends and receives, so creating one is only the hosted mailbox record.
 */
import { createCloudflareMailbox, MailboxTakenError } from '../../lib/cloudflare-mail/mailboxes';
import { withDb } from '../../lib/server-utils';
import { getZeroAgent, getZeroDB } from '../../lib/server-utils';
import { privateProcedure, router } from '../trpc';
import { memberBusiness } from '../../lib/teams';
import { MailboxLimitError } from '../../lib/usage';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { localPartSchema } from '../../lib/schemas';
import { z } from 'zod';
import { logError } from '../../lib/log-error';

/** Operator-configured AI Inbx domains (comma-separated), e.g. the workspace's `<slug>.aiinbx.app`. */
const aiInbxDomains = () =>
  (env.AIINBX_MAIL_DOMAINS ?? '')
    .split(',')
    .map((domain) => domain.trim().toLowerCase())
    .filter(Boolean);

export const aiInbxMailRouter = router({
  createMailbox: privateProcedure
    .input(
      z.object({
        localPart: localPartSchema,
        domain: z.string().trim().toLowerCase(),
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
      const { id } = await withDb((db) =>
        createCloudflareMailbox(db, {
          userId,
          address,
          domain: input.domain,
          name: input.name || null,
          providerId: 'aiinbx',
        }),
      ).catch((error) => {
        if (error instanceof MailboxTakenError)
          throw new TRPCError({ code: 'CONFLICT', message: error.message });
        if (error instanceof MailboxLimitError)
          throw new TRPCError({ code: 'FORBIDDEN', message: error.message });
        throw error;
      });
      const zdb = await getZeroDB(userId);
      if (!(await zdb.findUser())?.defaultConnectionId)
        await zdb.updateUser({ defaultConnectionId: id });
      try {
        // Opens the mailbox once so its folders exist before the first message arrives.
        await (await getZeroAgent(id)).retryMailboxSync();
      } catch (error) {
        logError('aiInbxMail.createMailbox warm-up', error, ctx.c, { level: 'warn' });
      }
      return { id, address };
    }),
});
