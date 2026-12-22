import { boughtPlan, settleAddOns } from '../../lib/usage/add-ons';
import { billing, BillingError } from '../../lib/billing';
import { privateProcedure, router } from '../trpc';
import { withDb } from '../../lib/server-utils';
import { logError } from '../../lib/log-error';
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
  /** Called once as the app opens: stops add-ons the owner no longer needs, after answering. */
  settle: privateProcedure.mutation(({ ctx }) => {
    ctx.c.executionCtx.waitUntil(
      withDb(async (db) => {
        const person = await personOf(db, ctx.sessionUser.id);
        if (person) await settleAddOns(db, person);
      }).catch((error) => logError('add-on settle', error)),
    );
  }),
  checkout: personProcedure
    // billing-management refuses a success URL outside this app's origins.
    .input(plan.extend({ successUrl: z.url().optional() }))
    .mutation(async ({ ctx, input }) => {
      const { idToken, orgId } = ctx.person;
      // Billing refuses a plan they still have, so one it sells is new.
      const session = await answer(
        billing(env).checkout(idToken, input.plan, input.successUrl ?? inbox()),
      );
      await withDb((db) => boughtPlan(db, orgId, input.plan));
      return session;
    }),
  // The id is the browser's, made once per click, so a retry is never charged twice.
  purchase: personProcedure
    .input(plan.extend({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const { idToken, orgId } = ctx.person;
      const bought = await answer(billing(env).purchase(idToken, input.id, input.plan));
      // The money may be taken already, so this never fails the purchase.
      await withDb((db) => boughtPlan(db, orgId, input.plan)).catch((error) =>
        logError('add-on bought', error),
      );
      return bought;
    }),
  portal: personProcedure.mutation(({ ctx }) =>
    answer(billing(env).portal(ctx.person.idToken, inbox())),
  ),
});
