import { activeConnectionProcedure, aiConnectionProcedure } from '../../trpc';
import { getZeroAgent, withDb } from '../../../lib/server-utils';
import { mailboxMemoryStore } from '../../../lib/ai/context';
import { getUserAiSettings } from '../../../lib/ai-access';
import { ReasonError } from '../../../lib/error-reasons';
import { resolveAiScope } from '../../../lib/ai/scope';
import { z } from 'zod';

/** The active mailbox's AI memory, for its owner to download; works with AI turned off. */
export const exportMemory = activeConnectionProcedure.query(({ ctx }) =>
  withDb(async (db) =>
    mailboxMemoryStore(
      db,
      await resolveAiScope(db, ctx.sessionUser.id, ctx.activeConnection.id),
    ).export(),
  ),
);

/** Draws lasting facts from one thread of the active mailbox, at its holder's request. */
export const rememberThread = aiConnectionProcedure
  .input(z.object({ threadId: z.string().min(1) }))
  .mutation(async ({ ctx, input }) => {
    if ((await getUserAiSettings(ctx.aiScope.userId)).memoryFacts === 'off')
      throw new ReasonError('aiDisabled');
    await (await getZeroAgent(ctx.aiScope.connectionId)).rememberThread(input.threadId);
  });

/** Forgets what the AI learned from the active mailbox; its mail stays. Works with AI off. */
export const forgetMemory = activeConnectionProcedure.mutation(async ({ ctx }) =>
  (await getZeroAgent(ctx.activeConnection.id)).forgetMemory(),
);
