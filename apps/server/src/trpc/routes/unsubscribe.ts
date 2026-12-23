/**
 * What an unsubscribe link in a marketing email opens, without a sign-in. Reading changes nothing,
 * since mail scanners open links; it tells the business's name and never the address.
 */
import { createRateLimiterMiddleware, publicProcedure, router } from '../trpc';
import { addOptOuts, optOutAddress } from '../../lib/outreach/opt-outs';
import { shareOptOuts } from '../../lib/outreach/copy-opt-outs';
import { openUnsubscriber } from '../../lib/outreach/link';
import { ReasonError } from '../../lib/error-reasons';
import { withDb } from '../../lib/server-utils';
import { organization } from '../../db/schema';
import type { DB } from '../../db';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

const linkProcedure = publicProcedure
  .use(createRateLimiterMiddleware('unsubscribe'))
  .input(z.object({ token: z.string() }));

/** Whose link it is; one refusal for every link that doesn't work, a deleted business's too. */
const openLink = async (db: DB, token: string) => {
  const unsubscriber = await openUnsubscriber(token);
  const business =
    unsubscriber &&
    (await db.query.organization.findFirst({
      columns: { name: true },
      where: eq(organization.id, unsubscriber.organizationId),
    }));
  if (!business) throw new ReasonError('unsubscribeLinkBroken');
  return { business: business.name, unsubscriber };
};

export const unsubscribeRouter = router({
  business: linkProcedure.query(({ input }) =>
    withDb(async (db) => (await openLink(db, input.token)).business),
  ),
  confirm: linkProcedure.mutation(({ ctx, input }) =>
    withDb(async (db) => {
      const { unsubscriber } = await openLink(db, input.token);
      await addOptOuts(db, [{ ...unsubscriber, reason: 'unsubscribe' }]);
      // After ours, which decides: they need not wait for a provider.
      ctx.c.executionCtx.waitUntil(
        shareOptOuts(unsubscriber.organizationId, [optOutAddress(unsubscriber.address)]),
      );
    }),
  ),
});
