import { privateAddress } from '@zero/server/private-address';
import { clientEnv } from '@/lib/client-env';
import * as Sentry from '@sentry/react';

const backend = new URL(import.meta.env.VITE_PUBLIC_BACKEND_URL);
const dsn = clientEnv.sentryDsn;

/** Where a Sentry breadcrumb keeps an address (fetch, xhr, navigation). */
const URL_KEYS = ['url', 'from', 'to'];
const hideIn = (data: Record<string, unknown> | undefined) => {
  for (const key of URL_KEYS)
    if (typeof data?.[key] === 'string') data[key] = privateAddress(data[key]);
};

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
  // Addresses can carry a link's secret: hidden by the one rule in lib/private-address.
  beforeSend: (event) => {
    const request = event.request;
    if (request?.url) request.url = privateAddress(request.url);
    if (request?.headers?.Referer)
      request.headers.Referer = privateAddress(request.headers.Referer);
    return event;
  },
  beforeBreadcrumb: (crumb) => {
    hideIn(crumb.data);
    return crumb;
  },
});
