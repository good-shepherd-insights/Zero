import { unsubscribeRouter as unsubscribe } from '../trpc/routes/unsubscribe';
import { refusalAsJson } from '../lib/refusal-response';
import type { HonoContext } from '../ctx';
import { env } from '../env';
import { Hono } from 'hono';

/** The address in a marketing email's List-Unsubscribe header (RFC 8058), for mail apps. */
export const unsubscribeRouter = new Hono<HonoContext>()
  .onError(refusalAsJson)
  // An app without one-click opens it like a link: the page asks first.
  .get('/:token', (c) =>
    c.redirect(
      `${env.VITE_PUBLIC_APP_URL}/unsubscribe/${encodeURIComponent(c.req.param('token'))}`,
    ),
  )
  .post('/:token', async (c) => {
    const { 'List-Unsubscribe': asked } = await c.req.parseBody();
    if (asked !== 'One-Click') return c.text('Bad Request', 400);
    await unsubscribe
      .createCaller({ c, sessionUser: c.var.sessionUser })
      .confirm({ token: c.req.param('token') });
    return c.body(null, 200);
  });
