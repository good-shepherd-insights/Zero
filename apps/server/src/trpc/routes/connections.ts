import { findMailProvider, isOffered, mailProviders, setupRouters } from '../../lib/mail-providers';
import { createRateLimiterMiddleware, privateProcedure, publicProcedure, router } from '../trpc';
import { getActiveConnection, getZeroAgent, getZeroDB } from '../../lib/server-utils';
import { clearMailboxChatData } from '../../lib/chat-attachments';
import { isConnectionActive } from '../../lib/connection-status';
import { ReasonError } from '../../lib/error-reasons';

import { TRPCError } from '@trpc/server';
import { env } from '../../env';
import { z } from 'zod';

export const connectionsRouter = router({
  ...setupRouters,
  /** The providers this deployment offers for new mailboxes, and how each one connects. */
  providers: privateProcedure.query(() =>
    mailProviders
      .filter((p) => isOffered(p, env))
      .map((p) => ({ id: p.id, connect: p.capabilities.connect })),
  ),
  list: privateProcedure
    .use(createRateLimiterMiddleware('get-connections'))
    .query(async ({ ctx }) => {
      const { sessionUser } = ctx;
      const db = await getZeroDB(sessionUser.id);
      const connections = await db.findManyConnections();

      const disconnectedIds = connections.filter((c) => !isConnectionActive(c)).map((c) => c.id);

      return {
        connections: connections.map((connection) => {
          return {
            id: connection.id,
            email: connection.email,
            name: connection.name,
            picture: connection.picture,
            createdAt: connection.createdAt,
            providerId: connection.providerId,
            capabilities: findMailProvider(connection.providerId)?.capabilities ?? null,
          };
        }),
        disconnectedIds,
      };
    }),
  setDefault: privateProcedure
    .input(z.object({ connectionId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const { connectionId } = input;
      const user = ctx.sessionUser;
      const db = await getZeroDB(user.id);
      const foundConnection = await db.findUserConnection(connectionId);
      if (!foundConnection) throw new TRPCError({ code: 'NOT_FOUND' });
      await db.updateUser({ defaultConnectionId: connectionId });
    }),
  delete: privateProcedure
    .input(z.object({ connectionId: z.string() }))
    .mutation(async ({ input, ctx }) => {
      const { connectionId } = input;
      const user = ctx.sessionUser;
      const db = await getZeroDB(user.id);
      // Only the owner's own mailbox: the chat cleanup below is not scoped to the user.
      if (!(await db.findUserConnection(connectionId))) throw new ReasonError('mailboxNotFound');
      // Before the row goes, while the mailbox still resolves. If the delete then fails, the
      // vectorize workflow writes the missing vectors again.
      await (await getZeroAgent(connectionId)).forgetMemory();
      await db.deleteConnection(connectionId);
      await clearMailboxChatData(connectionId);

      const activeConnection = await getActiveConnection();
      if (connectionId === activeConnection.id) await db.updateUser({ defaultConnectionId: null });
    }),
  getDefault: publicProcedure.query(async ({ ctx }) => {
    if (!ctx.sessionUser) return null;
    const connection = await (await getZeroDB(ctx.sessionUser.id)).findActiveConnection();
    // A new password account has no mailbox until it creates one.
    if (!connection) return null;
    return {
      id: connection.id,
      email: connection.email,
      name: connection.name,
      picture: connection.picture,
      createdAt: connection.createdAt,
      providerId: connection.providerId,
      capabilities: findMailProvider(connection.providerId)?.capabilities ?? null,
    };
  }),
});
