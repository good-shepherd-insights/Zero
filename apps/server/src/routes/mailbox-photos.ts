import { errorShapeOf, isReasonError, ReasonError } from '../lib/error-reasons';
import { readPhoto, removePhoto, storePhoto } from '../lib/mailbox-profile';
import { durableObjectStore, limitWithin } from '../lib/rate-limit-store';
import { findMailProvider, photoProviders } from '../lib/mail-providers';
import { RATE_LIMIT_TIMEOUT_MS, RATE_LIMITS } from '../lib/rate-limits';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { getZeroDB, withFreshDb } from '../lib/server-utils';
import { createMiddleware } from 'hono/factory';
import { colleaguePhotos } from '../lib/teams';
import { connection } from '../db/schema';
import type { HonoContext } from '../ctx';
import { and, eq } from 'drizzle-orm';
import { Hono } from 'hono';

/** Lets through the holder of a mailbox that keeps its photo here, within the upload limit. */
const mayChange = createMiddleware<HonoContext, '/:connectionId'>(async (c, next) => {
  const user = c.var.sessionUser;
  if (!user) return c.text('Unauthorized', 401);
  const { success } = await limitWithin(
    durableObjectStore,
    `ratelimit:mailbox-photo-change:${user.id}`,
    RATE_LIMITS['mailbox-photo-change'],
    RATE_LIMIT_TIMEOUT_MS,
  );
  if (!success) throw new ReasonError('rateLimited');
  const mailbox = await (await getZeroDB(user.id)).findUserConnection(c.req.param('connectionId'));
  if (!mailbox) throw new ReasonError('mailboxNotFound');
  if (findMailProvider(mailbox.providerId)?.capabilities.keepsProfile !== false)
    throw new ReasonError('mailboxLacksFeature');
  await next();
});

/** A mailbox's photo: changed by its holder, seen by them and the business it belongs to. */
export const mailboxPhotosRouter = new Hono<HonoContext>()
  .onError((error, c) => {
    // Refusals read as they do from tRPC; anything else is the app's to log and answer.
    if (!isReasonError(error)) throw error;
    return c.json(
      errorShapeOf(error, error.message),
      getHTTPStatusCodeFromError(error) as ContentfulStatusCode,
    );
  })
  /** The body is the photo's bytes. */
  .post('/:connectionId', mayChange, async (c) =>
    c.json({
      picture: await storePhoto(c.req.param('connectionId'), c.var.sessionUser!.id, c.req.raw),
    }),
  )
  .delete('/:connectionId', mayChange, async (c) => {
    await removePhoto(c.req.param('connectionId'), c.var.sessionUser!.id);
    return c.body(null, 204);
  })
  .get('/:connectionId', async (c) => {
    const user = c.var.sessionUser;
    if (!user) return c.text('Unauthorized', 401);
    const { connectionId } = c.req.param();

    // Fresh: the photo may have been put there a second ago.
    const visible = await withFreshDb(
      async (db) =>
        (await db.query.connection.findFirst({
          columns: { picture: true },
          where: and(eq(connection.id, connectionId), eq(connection.userId, user.id)),
        })) ?? (await colleaguePhotos(db, user.id, photoProviders, connectionId))[0],
    );
    const photo =
      visible?.picture && (await readPhoto(connectionId, visible.picture, c.req.raw.headers));
    if (!photo) return c.text('Not Found', 404);

    const headers = {
      // Asked again each time, so a removed photo is gone at once.
      'Cache-Control': 'private, no-cache',
      ETag: photo.httpEtag,
    };
    if (!('body' in photo)) return c.body(null, 304, headers);
    return c.body(photo.body, 200, {
      ...headers,
      'Content-Type': photo.httpMetadata?.contentType ?? 'application/octet-stream',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'",
    });
  });
