import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import { errorShapeOf, isReasonError } from './error-reasons';
import type { Context } from 'hono';

/** A plain route's onError: refusals read as they do from tRPC, the rest is the app's to log. */
export const refusalAsJson = (error: Error, c: Context) => {
  if (!isReasonError(error)) throw error;
  return c.json(
    errorShapeOf(error, error.message),
    getHTTPStatusCodeFromError(error) as ContentfulStatusCode,
  );
};
