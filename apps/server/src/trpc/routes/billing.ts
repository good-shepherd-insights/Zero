import { billing, BillingError } from '../../lib/billing';
import { privateProcedure, router } from '../trpc';
import { withDb } from '../../lib/server-utils';
import { personOf } from '../../lib/zitadel';
import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

// Billing reads the company and the person's role from their Zitadel ID token, never from 0mail.
const personProcedure = privateProcedure.use(async ({ ctx, next }) => {
  const person = await withDb((db) => personOf(db, ctx.sessionUser.id));
  if (!person)
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Sign in again to manage billing.' });
  return next({ ctx: { person } });
});
// 401: their token expired; 403: not the owner; 409: a plan they have.
const codes: Record<number, TRPCError['code']> = {
  401: 'UNAUTHORIZED',
  403: 'FORBIDDEN',
  409: 'CONFLICT',
};
const answer = <T>(run: Promise<T>) =>
  run.catch((error: unknown) => {
    if (!(error instanceof BillingError)) throw error;
    throw new TRPCError({
      code: codes[error.status] ?? 'INTERNAL_SERVER_ERROR',
      message: error.message,
    });
  });
const plan = z.object({ plan: z.string().min(1) });
const inbox = () => `${env.VITE_PUBLIC_APP_URL}/mail/inbox`;

/** The company's billing: one customer, plans and saved card across every product it uses. */
export const billingRouter = router({
  account: personProcedure.query(({ ctx }) => answer(billing(env).account(ctx.person.orgId))),
  checkout: personProcedure
    // billing-management refuses a success URL outside this app's origins.
    .input(plan.extend({ successUrl: z.url().optional() }))
    .mutation(({ ctx, input }) =>
      answer(billing(env).checkout(ctx.person.idToken, input.plan, input.successUrl ?? inbox())),
    ),
  // The id is the browser's, made once per click, so a retry is never charged twice.
  purchase: personProcedure
    .input(plan.extend({ id: z.string().uuid() }))
    .mutation(({ ctx, input }) =>
      answer(billing(env).purchase(ctx.person.idToken, input.id, input.plan)),
    ),
  portal: personProcedure.mutation(({ ctx }) =>
    answer(billing(env).portal(ctx.person.idToken, inbox())),
  ),
});
