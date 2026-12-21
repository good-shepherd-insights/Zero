import { clientEnv } from '@/lib/client-env';
import * as Sentry from '@sentry/react';

const backend = new URL(import.meta.env.VITE_PUBLIC_BACKEND_URL);
const dsn = clientEnv.sentryDsn;

// Crash reports go through our server's tunnel, which logs them and forwards them to Sentry only
// for the configured project. With none, the SDK still needs a DSN: our own backend's.
Sentry.init({
  dsn: dsn ?? `${backend.protocol}//crash@${backend.host}/0`,
  tunnel: `${backend.origin}/monitoring/sentry`,
  // Replays and traces only go to a real Sentry project; the tunnel alone keeps crashes only.
  ...(dsn && {
    integrations: [Sentry.replayIntegration()],
    tracesSampleRate: 1,
    replaysSessionSampleRate: 0.1,
    replaysOnErrorSampleRate: 1.0,
  }),
  debug: false,
});
