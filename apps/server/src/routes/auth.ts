import { endSessionUrl, zitadelConfig } from '../lib/zitadel';
import type { HonoContext } from '../ctx';
import { env } from '../env';
import { Hono } from 'hono';

const publicRouter = new Hono<HonoContext>();

// Sign-out's last step: ends the Zitadel session too, then Zitadel returns to /login.
publicRouter.get('/end-session', (c) =>
  c.redirect(endSessionUrl(zitadelConfig(env), `${env.VITE_PUBLIC_APP_URL}/login`)),
);

export { publicRouter };
