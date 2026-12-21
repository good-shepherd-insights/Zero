import { orgShareStore, otherMailboxes } from '../../../lib/ai/context/shared';
import { activeConnectionProcedure, aiConnectionProcedure } from '../../trpc';
import { contextConfig, mailboxMemoryStore } from '../../../lib/ai/context';
import { getUserAiSettings } from '../../../lib/ai-access';
import { ReasonError } from '../../../lib/error-reasons';
import { getZeroAgent } from '../../../lib/server-utils';
import { scoped } from './sharing';
import { z } from 'zod';

const key = z.string().min(1).max(contextConfig.memory.keyMaxChars);

/** The active mailbox's AI memory, for its owner to download; works with AI turned off. */
export const exportMemory = activeConnectionProcedure.query(({ ctx }) =>
  scoped(ctx, async (db, scope) => ({
    ...(await mailboxMemoryStore(db, scope).export()),
    sharedWithBusiness: await orgShareStore(db, scope).list(),
    alwaysReads: (await otherMailboxes(db, scope)).filter((m) => m.always).map((m) => m.email),
  })),
);

/** The active mailbox's facts, newest first, each with the sender and date of its thread. */
export const memoryFacts = activeConnectionProcedure.query(({ ctx }) =>
  scoped(ctx, async (db, scope) => {
    const facts = await mailboxMemoryStore(db, scope).list();
    const threadIds = [...new Set(facts.flatMap((f) => (f.threadId ? [f.threadId] : [])))];
    const sources = threadIds.length
      ? await (await getZeroAgent(scope.connectionId)).factSources(threadIds)
      : [];
    const from = new Map(sources.map((s) => [s.threadId, { sender: s.sender, date: s.date }]));
    return facts.map((f) => ({ ...f, from: f.threadId ? from.get(f.threadId) : undefined }));
  }),
);

/** Draws lasting facts from one thread of the active mailbox, at its holder's request. */
export const rememberThread = aiConnectionProcedure
  .input(z.object({ threadId: z.string().min(1) }))
  .mutation(async ({ ctx, input }) => {
    if ((await getUserAiSettings(ctx.aiScope.userId)).memoryFacts === 'off')
      throw new ReasonError('aiDisabled');
    return (await getZeroAgent(ctx.aiScope.connectionId)).rememberThread(input.threadId);
  });

/** The holder rewrites a fact; it becomes theirs, so the AI won't overwrite it. */
export const editFact = activeConnectionProcedure
  .input(z.object({ key, fact: z.string() }))
  .mutation(({ ctx, input }) =>
    scoped(ctx, (db, scope) =>
      mailboxMemoryStore(db, scope).remember({ ...input, source: 'user' }),
    ),
  );

/** Forgets these facts (one, or the ones a Remember just saved). */
export const forgetFacts = activeConnectionProcedure
  .input(z.object({ keys: z.array(key).min(1).max(contextConfig.memory.maxFacts) }))
  .mutation(({ ctx, input }) =>
    scoped(ctx, async (db, scope) => {
      const memory = mailboxMemoryStore(db, scope);
      for (const k of input.keys) await memory.forget(k);
    }),
  );

/** Undoes a Remember: each fact it saved is forgotten, or set back to the text it replaced. */
export const undoRemember = activeConnectionProcedure
  .input(
    z.object({
      facts: z
        .array(
          z.object({
            key,
            previous: z.object({ fact: z.string(), threadId: z.string().nullable() }).optional(),
          }),
        )
        .min(1)
        .max(contextConfig.memory.maxFacts),
    }),
  )
  .mutation(({ ctx, input }) =>
    scoped(ctx, async (db, scope) => {
      const memory = mailboxMemoryStore(db, scope);
      for (const { key, previous } of input.facts)
        if (!previous) await memory.forget(key);
        // Only the agent's own facts are ever replaced by a Remember, so they go back as its.
        else
          await memory.remember({
            key,
            fact: previous.fact,
            source: 'agent',
            threadId: previous.threadId ?? undefined,
          });
    }),
  );

/** Forgets what the AI learned from the active mailbox; its mail stays. Works with AI off. */
export const forgetMemory = activeConnectionProcedure.mutation(async ({ ctx }) =>
  (await getZeroAgent(ctx.activeConnection.id)).forgetMemory(),
);
