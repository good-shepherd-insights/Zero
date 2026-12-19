import type { LabelStorage } from './mail-label-store';
import { env } from '../env';

type Unit = 'ms' | 's' | 'm' | 'h' | 'd';
export type Duration = `${number} ${Unit}` | `${number}${Unit}`;
/** At most `tokens` requests per `window`, per identifier. */
export type RateLimit = { tokens: number; window: Duration };
type LimitResult = { success: boolean; limit: number; remaining: number; reset: number };

/** Where hits are counted, per key. */
export interface RateLimitStore {
  limit(key: string, tokens: number, windowMs: number): Promise<LimitResult>;
}

const UNIT_MS: Record<Unit, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };

export const durationMs = (window: Duration) => {
  const match = /^(\d+)\s?(ms|s|m|h|d)$/.exec(window);
  if (!match) throw new Error(`Invalid rate limit window: ${window}`);
  return Number(match[1]) * UNIT_MS[match[2] as Unit];
};

export class RateLimitTimeoutError extends Error {
  constructor() {
    super('Rate limit check timed out');
  }
}

/** One hit on `key`, refused with RateLimitTimeoutError when the store takes over `timeoutMs`. */
export const limitWithin = async (
  store: RateLimitStore,
  key: string,
  { tokens, window }: RateLimit,
  timeoutMs: number,
) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    store.limit(key, tokens, durationMs(window)),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new RateLimitTimeoutError()), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
};

/** The default store: one RateLimiter Durable Object per key, so limits hold across isolates. */
export const durableObjectStore: RateLimitStore = {
  limit: (key, tokens, windowMs) =>
    env.RATE_LIMITER.get(env.RATE_LIMITER.idFromName(key)).limit(tokens, windowMs),
};

/**
 * A sliding window log for one key (one Durable Object per key): a row per counted hit, kept
 * until it leaves the window. At most `tokens` rows, so it never outgrows the limit.
 */
export class RateLimitWindow {
  constructor(private storage: LabelStorage) {}

  // Recreated on use: the object's storage is deleted whenever the window empties.
  private initialize() {
    this.storage.exec('CREATE TABLE IF NOT EXISTS rate_limit_hits (expires_at INTEGER NOT NULL)');
  }

  private expiries(now: number) {
    this.storage.exec('DELETE FROM rate_limit_hits WHERE expires_at <= ?', now);
    const [row] = [
      ...this.storage.exec(
        'SELECT COUNT(*) AS n, MIN(expires_at) AS first, MAX(expires_at) AS last FROM rate_limit_hits',
      ),
    ];
    return { count: Number(row?.n ?? 0), first: row?.first, last: row?.last };
  }

  /** Counts a hit when under `tokens` per `windowMs`; `cleanupAt` is when the window empties. */
  hit(tokens: number, windowMs: number, now: number): LimitResult & { cleanupAt: number } {
    if (!Number.isInteger(tokens) || tokens < 1 || !Number.isInteger(windowMs) || windowMs < 1) {
      throw new Error('Invalid rate limit');
    }
    let result!: LimitResult & { cleanupAt: number };
    this.storage.transaction(() => {
      this.initialize();
      const { count, first, last } = this.expiries(now);
      const success = count < tokens;
      if (success) this.storage.exec('INSERT INTO rate_limit_hits VALUES (?)', now + windowMs);
      result = {
        success,
        limit: tokens,
        remaining: Math.max(0, tokens - count - (success ? 1 : 0)),
        reset: Number(first ?? now + windowMs),
        cleanupAt: success ? now + windowMs : Number(last),
      };
    });
    return result;
  }

  /** Drops expired hits; the time the last one left expires, or null when none are left. */
  prune(now: number): number | null {
    let last: number | null = null;
    this.storage.transaction(() => {
      this.initialize();
      const window = this.expiries(now);
      last = window.count ? Number(window.last) : null;
    });
    return last;
  }
}
