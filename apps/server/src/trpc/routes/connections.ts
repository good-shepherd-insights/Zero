import {
  findMailProvider,
  photoProviders,
  isOffered,
  mailProviders,
  setupRouters,
} from '../../lib/mail-providers';
import {
  findOpenConnection,
  getZeroAgent,
  getZeroDB,
  withDb,
  withFreshDb,
} from '../../lib/server-utils';
import { createRateLimiterMiddleware, privateProcedure, publicProcedure, router } from '../trpc';
import { removeMailboxesAndPlans } from '../../lib/remove-mailbox-plans';
import { saveProfile, senderName } from '../../lib/mailbox-profile';
import { isConnectionActive } from '../../lib/connection-status';
import { mailboxesKeptByBusiness } from '../../lib/teams/leave';
import { ReasonError } from '../../lib/error-reasons';
import { colleaguePhotos } from '../../lib/teams';
import { endLogin } from '../../lib/oauth-login';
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
      const [connections, kept] = await Promise.all([
        db.findManyConnections(),
        withDb((db) => mailboxesKeptByBusiness(db, sessionUser.id)),
      ]);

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
            deletable: !kept.includes(connection.id),
          };
        }),
        disconnectedIds,
      };
    }),
  /** Sets the sender name of a mailbox that keeps it here. Its photo: routes/mailbox-photos.ts. */
  setName: privateProcedure
    .use(createRateLimiterMiddleware('mailbox-name'))
    .input(z.object({ connectionId: z.string(), name: senderName }))
    .mutation(async ({ input: { connectionId, name }, ctx }) => {
      const { id: userId } = ctx.sessionUser;
      const mailbox = await (await getZeroDB(userId)).findUserConnection(connectionId);
      if (!mailbox) throw new ReasonError('mailboxNotFound');
      if (findMailProvider(mailbox.providerId)?.capabilities.keepsProfile !== false)
        throw new ReasonError('mailboxLacksFeature');
      await saveProfile(connectionId, userId, { name });
      // Without signing in: a mailbox waiting to be reconnected can be renamed too.
      await (await getZeroAgent(connectionId, { initializeAuth: false })).readSenderName();
      return { name };
    }),
  /** The photos of people in the caller's businesses, by address. */
  photos: privateProcedure
    .use(createRateLimiterMiddleware('mailbox-photos'))
    .query(({ ctx }) => withDb((db) => colleaguePhotos(db, ctx.sessionUser.id, photoProviders))),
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
      const mailbox = await db.findUserConnection(connectionId);
      if (!mailbox) throw new ReasonError('mailboxNotFound');
      if ((await withFreshDb((db) => mailboxesKeptByBusiness(db, user.id))).includes(connectionId))
        throw new ReasonError('businessKeepsMailbox');
      const removed = await removeMailboxesAndPlans([connectionId], () =>
        db.deleteConnection(connectionId),
      );
      await endLogin(mailbox);

      return removed;
    }),
  getDefault: publicProcedure.query(async ({ ctx }) => {
    if (!ctx.sessionUser) return null;
    const db = await getZeroDB(ctx.sessionUser.id);
    const connection = await findOpenConnection(ctx.sessionUser.id).catch((error: unknown) => {
      // The tab's mailbox is gone: this answer moves the tab to the one opened last.
      if (error instanceof ReasonError) return db.findActiveConnection();
      throw error;
    });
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
