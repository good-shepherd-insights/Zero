import { orgShareStore, otherMailboxes, setMailboxGrant } from '../../../lib/ai/context/shared';
import { resolveAiScope, type AiScope } from '../../../lib/ai/scope';
import { contextConfig } from '../../../lib/ai/context';
import { activeConnectionProcedure } from '../../trpc';
import { ourAi } from '../../../lib/ai/memory-gate';
import { withDb } from '../../../lib/server-utils';
import type { DB } from '../../../db';
import { z } from 'zod';

/** The active mailbox's scope, for its holder in our app: the one way these routes reach a store. */
export const scoped = <T>(
  ctx: { sessionUser: { id: string }; activeConnection: { id: string } },
  run: (db: DB, scope: AiScope) => Promise<T>,
) =>
  withDb(async (db) =>
    run(db, ourAi(await resolveAiScope(db, ctx.sessionUser.id, ctx.activeConnection.id))),
  );

const share = z.object({ kind: z.enum(contextConfig.shared.kinds), ref: z.string().min(1) });

/** The holder's other mailboxes, and which ones this one's AI may always read. */
export const otherMailboxAccess = activeConnectionProcedure.query(({ ctx }) =>
  scoped(ctx, (db, scope) => otherMailboxes(db, scope)),
);

export const setOtherMailboxAccess = activeConnectionProcedure
  .input(z.object({ connectionId: z.string().min(1), always: z.boolean() }))
  .mutation(({ ctx, input }) =>
    scoped(ctx, (db, scope) => setMailboxGrant(db, scope, input.connectionId, input.always)),
  );

/** What the active mailbox shares with its business. */
export const orgShares = activeConnectionProcedure.query(({ ctx }) =>
  scoped(ctx, (db, scope) => orgShareStore(db, scope).list()),
);

export const shareWithOrg = activeConnectionProcedure
  .input(share)
  .mutation(({ ctx, input }) => scoped(ctx, (db, scope) => orgShareStore(db, scope).share(input)));

export const unshareWithOrg = activeConnectionProcedure
  .input(share)
  .mutation(({ ctx, input }) =>
    scoped(ctx, (db, scope) => orgShareStore(db, scope).unshare(input.kind, input.ref)),
  );
