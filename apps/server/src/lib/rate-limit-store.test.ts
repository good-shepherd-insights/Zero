import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LabelStorage } from './mail-label-store';
import type { RouteLimit } from './rate-limits';
import { DatabaseSync } from 'node:sqlite';

const stub = { limit: vi.fn() };
const env = {
  RATE_LIMITER: { idFromName: vi.fn((name: string) => `id:${name}`), get: vi.fn(() => stub) },
};
vi.mock('../env', () => ({ env }));
vi.mock('./server-utils', () => ({ getActiveConnection: vi.fn(), getZeroDB: vi.fn() }));
vi.mock('./ai-access', () => ({ assertAiEnabled: vi.fn() }));
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));

const { RateLimitWindow } = await import('./rate-limit-store');
const { RateLimiter } = await import('../routes/rate-limiter');
const { routeLimiter, publicProcedure, router } = await import('../trpc/trpc');

function sqlite(db: () => DatabaseSync): LabelStorage {
  return {
    exec(sql, ...args) {
      const statement = db().prepare(sql);
      return /^\s*SELECT/i.test(sql)
        ? (statement.all(...args) as Record<string, string | number | null>[])
        : (statement.run(...args), []);
    },
    transaction(fn) {
      db().exec('BEGIN');
      try {
        fn();
        db().exec('COMMIT');
      } catch (error) {
        db().exec('ROLLBACK');
        throw error;
      }
    },
  };
}

const rows = (storage: LabelStorage) =>
  Number([...storage.exec('SELECT COUNT(*) AS n FROM rate_limit_hits')][0]?.n);

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

describe('RateLimitWindow', () => {
  const fresh = () => {
    const db = new DatabaseSync(':memory:');
    const storage = sqlite(() => db);
    return { db, storage, window: new RateLimitWindow(storage) };
  };

  it('counts hits and refuses past the limit', () => {
    const { window } = fresh();
    expect(window.hit(2, 60_000, 1_000)).toEqual({
      success: true,
      limit: 2,
      remaining: 1,
      reset: 61_000,
      cleanupAt: 61_000,
    });
    expect(window.hit(2, 60_000, 2_000)).toMatchObject({ success: true, remaining: 0 });
    expect(window.hit(2, 60_000, 3_000)).toEqual({
      success: false,
      limit: 2,
      remaining: 0,
      reset: 61_000,
      cleanupAt: 62_000,
    });
  });

  it('frees each hit once it leaves the sliding window', () => {
    const { window } = fresh();
    window.hit(2, 10_000, 0);
    window.hit(2, 10_000, 5_000);
    expect(window.hit(2, 10_000, 9_999).success).toBe(false);
    expect(window.hit(2, 10_000, 10_000)).toMatchObject({ success: true, remaining: 0 });
    expect(window.hit(2, 10_000, 14_999).success).toBe(false);
    expect(window.hit(2, 10_000, 15_000).success).toBe(true);
  });

  it('never keeps more rows than the limit, and prunes expired ones', () => {
    const { storage, window } = fresh();
    for (let i = 0; i < 50; i++) window.hit(3, 10_000, i);
    expect(rows(storage)).toBe(3);
    expect(window.prune(10_001)).toBe(10_002);
    expect(rows(storage)).toBe(1);
    expect(window.prune(10_002)).toBeNull();
    expect(rows(storage)).toBe(0);
  });

  it('recreates its table after the storage was deleted', () => {
    const { db, window } = fresh();
    window.hit(1, 1_000, 0);
    db.exec('DROP TABLE rate_limit_hits');
    expect(window.hit(1, 1_000, 0).success).toBe(true);
  });

  it('rejects a malformed limit', () => {
    const { window } = fresh();
    expect(() => window.hit(0, 1_000, 0)).toThrow('Invalid rate limit');
    expect(() => window.hit(1, 0.5, 0)).toThrow('Invalid rate limit');
  });
});

describe('RateLimiter (Durable Object)', () => {
  const fixture = () => {
    let db = new DatabaseSync(':memory:');
    const storage = sqlite(() => db);
    const setAlarm = vi.fn(async (_at: number) => {});
    const deleteAll = vi.fn(async () => {
      db = new DatabaseSync(':memory:');
    });
    const ctx = {
      storage: {
        sql: { exec: storage.exec },
        transactionSync: storage.transaction,
        setAlarm,
        deleteAll,
      },
    };
    return { limiter: new RateLimiter(ctx as never, {} as never), setAlarm, deleteAll };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });

  it('limits and schedules cleanup for when the window empties', async () => {
    const { limiter, setAlarm } = fixture();
    expect(await limiter.limit(1, 60_000)).toEqual({
      success: true,
      limit: 1,
      remaining: 0,
      reset: 60_000,
    });
    expect(setAlarm).toHaveBeenLastCalledWith(60_000);
    vi.setSystemTime(30_000);
    expect((await limiter.limit(1, 60_000)).success).toBe(false);
    expect(setAlarm).toHaveBeenLastCalledWith(60_000);
  });

  it('deletes its storage once every hit has expired, and starts afresh', async () => {
    const { limiter, deleteAll } = fixture();
    await limiter.limit(5, 60_000);
    vi.setSystemTime(60_000);
    await limiter.alarm();
    expect(deleteAll).toHaveBeenCalledOnce();
    expect((await limiter.limit(5, 60_000)).remaining).toBe(4);
  });

  it('reschedules cleanup while hits remain', async () => {
    const { limiter, deleteAll, setAlarm } = fixture();
    await limiter.limit(5, 60_000);
    vi.setSystemTime(10_000);
    await limiter.limit(5, 60_000);
    vi.setSystemTime(60_000);
    await limiter.alarm();
    expect(deleteAll).not.toHaveBeenCalled();
    expect(setAlarm).toHaveBeenLastCalledWith(70_000);
  });
});

describe('routeLimiter', () => {
  const handler = vi.fn(() => 'ok');
  const limits = {
    open: { tokens: 2, window: '1m' },
    closed: { tokens: 2, window: '1m', failClosed: true },
    capped: { tokens: 2, window: '1m', failClosed: true, global: { tokens: 50, window: '1m' } },
  } satisfies Record<string, RouteLimit>;
  const caller = (name: keyof typeof limits, sessionUser?: { id: string }, ip?: string) => {
    const limited = publicProcedure.use(routeLimiter(name, limits[name])).query(handler);
    const headers = new Headers();
    const c = {
      req: { header: (name: string) => (name === 'cf-connecting-ip' ? ip : undefined) },
      res: { headers },
      var: {},
    };
    return { call: router({ limited }).createCaller({ c, sessionUser } as never).limited, headers };
  };
  const allowed = { success: true, limit: 2, remaining: 1, reset: 60_000 };
  beforeEach(() => handler.mockClear());

  it('counts a signed-in user by user id in the Durable Object store', async () => {
    stub.limit.mockResolvedValueOnce(allowed);
    const { call, headers } = caller('open', { id: 'user-1' }, '203.0.113.7');
    await expect(call()).resolves.toBe('ok');
    expect(env.RATE_LIMITER.idFromName).toHaveBeenCalledWith('ratelimit:open:user-1');
    expect(stub.limit).toHaveBeenCalledWith(2, 60_000);
    expect(headers.get('X-RateLimit-Remaining')).toBe('1');
  });

  it('counts a request without a session by IP', async () => {
    stub.limit.mockResolvedValueOnce(allowed);
    await caller('open', undefined, '198.51.100.1').call();
    expect(env.RATE_LIMITER.idFromName).toHaveBeenCalledWith('ratelimit:open:198.51.100.1');
  });

  it('never pools unidentified requests: lets them through, or refuses them on a closed route', async () => {
    stub.limit.mockClear();
    await expect(caller('open').call()).resolves.toBe('ok');
    await expect(caller('closed').call()).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(stub.limit).not.toHaveBeenCalled();
  });

  it('refuses a request over the limit', async () => {
    stub.limit.mockResolvedValueOnce({ ...allowed, success: false, remaining: 0 });
    await expect(caller('open', { id: 'user-1' }).call()).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    expect(handler).not.toHaveBeenCalled();
  });

  it('spends the global key only after the caller passes, and refuses when it is spent', async () => {
    stub.limit.mockClear();
    stub.limit.mockResolvedValueOnce({ ...allowed, success: false });
    await expect(caller('capped', undefined, '198.51.100.2').call()).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    expect(stub.limit).toHaveBeenCalledTimes(1);
    stub.limit.mockResolvedValueOnce(allowed).mockResolvedValueOnce({ ...allowed, success: false });
    await expect(caller('capped', undefined, '198.51.100.2').call()).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
    });
    expect(env.RATE_LIMITER.idFromName).toHaveBeenCalledWith('ratelimit:capped:global');
    expect(stub.limit).toHaveBeenLastCalledWith(50, 60_000);
  });

  it('lets a request through when the store fails, unless the route fails closed', async () => {
    stub.limit.mockRejectedValueOnce(new Error('Durable Object unavailable'));
    await expect(caller('open', { id: 'user-1' }).call()).resolves.toBe('ok');
    stub.limit.mockRejectedValueOnce(new Error('Durable Object unavailable'));
    await expect(caller('closed', { id: 'user-1' }).call()).rejects.toThrow(
      'Durable Object unavailable',
    );
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('refuses on a closed route when the store does not answer in time', async () => {
    vi.useFakeTimers();
    stub.limit.mockReturnValueOnce(new Promise(() => {}));
    const result = expect(caller('closed', { id: 'user-1' }).call()).rejects.toThrow(
      'Rate limit check timed out',
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await result;
    expect(handler).not.toHaveBeenCalled();
  });

  it('gives each store call its own time budget, so a slow caller and global check both count', async () => {
    vi.useFakeTimers();
    const slow = () => new Promise((resolve) => setTimeout(() => resolve(allowed), 1_500));
    stub.limit.mockImplementationOnce(slow).mockImplementationOnce(slow);
    const result = caller('capped', undefined, '198.51.100.3').call();
    await vi.advanceTimersByTimeAsync(3_000);
    await expect(result).resolves.toBe('ok');
  });

  it('takes a pluggable store', async () => {
    const store = { limit: vi.fn(async () => allowed) };
    stub.limit.mockClear();
    const limited = publicProcedure
      .use(routeLimiter('plugged', { tokens: 5, window: '10 s' }, store))
      .query(handler);
    const c = { req: { header: () => undefined }, res: { headers: new Headers() } };
    await router({ limited })
      .createCaller({ c, sessionUser: { id: 'u' } } as never)
      .limited();
    expect(store.limit).toHaveBeenCalledWith('ratelimit:plugged:u', 5, 10_000);
    expect(stub.limit).not.toHaveBeenCalled();
  });
});
