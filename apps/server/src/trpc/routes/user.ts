import { assertCanLeave, mailboxHeirs } from '../../lib/teams/leave';
import { privateProcedure, router } from '../trpc';
import { withDb } from '../../lib/server-utils';

export const userRouter = router({
  delete: privateProcedure.mutation(async ({ ctx }) => {
    // Refused here too, before the confirmation email, when the business has no one to take over or
    // would go on paying.
    await withDb((db) => mailboxHeirs(db, ctx.sessionUser.id));
    await assertCanLeave(ctx.sessionUser.id);
    const { success, message } = await ctx.c.var.auth.api.deleteUser({
      body: {
        callbackURL: '/',
      },
      headers: ctx.c.req.raw.headers,
      request: ctx.c.req.raw,
    });
    return { success, message };
  }),
});
