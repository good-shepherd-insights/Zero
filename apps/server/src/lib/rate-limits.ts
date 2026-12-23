import type { RateLimit } from './rate-limit-store';

/**
 * A route's limit, per signed-in user or per IP. `failClosed` routes are abuse-sensitive: they
 * refuse the request when the limit can't be checked; every other route lets it through and logs.
 * `global` also caps the route across everyone, so per-IP limits can't be dodged by enumerating.
 */
export type RouteLimit = RateLimit & { failClosed?: boolean; global?: RateLimit };

/** How long one store call may take before the check counts as failed. */
export const RATE_LIMIT_TIMEOUT_MS = 2_000;

/** Every rate limit, by route: the one place to change one. */
export const RATE_LIMITS = {
  'get-connections': { tokens: 120, window: '1m' },
  'get-settings': { tokens: 120, window: '1m' },
  'get-labels': { tokens: 120, window: '1m' },
  'labels-post': { tokens: 60, window: '1m' },
  'labels-patch': { tokens: 60, window: '1m' },
  'labels-delete': { tokens: 60, window: '1m' },
  // The anonymous invite page: its id is the invite's secret.
  'team-invite-page': {
    tokens: 20,
    window: '1m',
    failClosed: true,
    // Far above one client's cap, so no single client can use it up for everyone.
    global: { tokens: 600, window: '1m' },
  },
  // An unsubscribe that can't be checked still goes through. High per caller: a mail app's servers
  // send many people's one-click requests from few addresses.
  // No limit across everyone: one caller must not use up another's opt-out.
  unsubscribe: { tokens: 300, window: '1m' },
  'mailbox-name': { tokens: 30, window: '10m' },
  'mailbox-addresses': { tokens: 30, window: '10m' },
  'mailbox-photos': { tokens: 120, window: '1m' },
  // Each upload is stored.
  'mailbox-photo-change': { tokens: 20, window: '10m', failClosed: true },
  // IMAP probes reach outside servers with what the user typed.
  'imap-discover': { tokens: 30, window: '10m', failClosed: true },
  'imap-test': { tokens: 20, window: '10m', failClosed: true },
  'imap-create': { tokens: 10, window: '10m', failClosed: true },
  // Each read starts a paid browser on the website the user typed.
  'website-read': { tokens: 10, window: '10m', failClosed: true },
  // Each press opens a setup session on the connect service and saves a row. Someone stuck on
  // nameservers may press "Open setup" again and again in one evening, so the cap is well above that.
  'domain-connect': { tokens: 30, window: '1h', failClosed: true },
  // Each check asks DNS about the domain the user typed.
  'mail-check': { tokens: 30, window: '10m', failClosed: true },
} satisfies Record<string, RouteLimit>;

export type RateLimitName = keyof typeof RATE_LIMITS;
