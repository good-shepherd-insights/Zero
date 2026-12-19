import { initTRPC, TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('./server-utils', () => ({
  getZeroDB: async () => ({ findUserSettings: async () => settings.value }),
  withDb: async (run: (db: unknown) => unknown) => run({}),
}));
vi.mock('../db', () => ({ createDb: vi.fn() }));
vi.mock('../env', () => ({ env: {} }));
// The plan's aiPerMinute per holder, as send-plans.json would give it.
const perMinute = vi.hoisted(() => ({ 'business:biz': 2, 'user:solo': 1, 'user:user-1': 1000 }) as Record<string, number>);
vi.mock('./usage', () => ({ aiPerMinuteOf: async (_db: unknown, holder: string) => perMinute[holder] }));
// A shared in-memory count per key, standing in for the RateLimiter object.
const hits = vi.hoisted(() => new Map<string, number>());
const storeDown = vi.hoisted(() => ({ value: false }));
vi.mock('./rate-limit-store', () => ({
  durableObjectStore: {},
  limitWithin: async (_store: unknown, key: string, { tokens }: { tokens: number }) => {
    if (storeDown.value) throw new Error('store down');
    const n = (hits.get(key) ?? 0) + 1;
    hits.set(key, n);
    return { success: n <= tokens };
  },
}));

const logError = vi.hoisted(() => vi.fn());
vi.mock('./log-error', () => ({ logError }));

const { aiErrorReason, guardAi, limitAi } = await import('./ai-access');

const scope = { orgId: null, connectionId: 'box-1', userId: 'user-1' };
const t = initTRPC.create();
const ai = t.procedure.use(({ next }) => guardAi(scope, next));
const caller = t
  .router({
    modelDown: ai.mutation(() => {
      throw new Error('OpenRouter 502: upstream provider error');
    }),
    badInput: ai.mutation(() => {
      throw new TRPCError({ code: 'BAD_REQUEST', message: 'Subject is required' });
    }),
    rateLimited: ai.mutation(() => {
      // The AI SDK wraps CloudflareAIError (code 'rate-limit') in its own APICallError.
      throw new Error('Failed after 3 attempts', {
        cause: Object.assign(new Error('Too many requests'), { statusCode: 429 }),
      });
    }),
    works: ai.mutation(() => 'drafted'),
  })
  .createCaller({});

describe('guardAi', () => {
  it('turns a failed model call into the aiFailed reason, keeping the cause', async () => {
    await expect(caller.modelDown()).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      reason: 'aiFailed',
      cause: expect.objectContaining({ message: expect.stringContaining('OpenRouter 502') }),
    });
  });

  it('leaves deliberate errors and results alone', async () => {
    await expect(caller.badInput()).rejects.toMatchObject({
      code: 'BAD_REQUEST',
      message: 'Subject is required',
    });
    expect(await caller.works()).toBe('drafted');
  });

  it('refuses before the procedure runs when the user turned AI off', async () => {
    settings.value = { settings: { ai: { disabled: true } } };
    try {
      await expect(caller.works()).rejects.toMatchObject({
        code: 'FORBIDDEN',
        reason: 'aiDisabled',
      });
    } finally {
      settings.value = null;
    }
  });
});

describe('aiErrorReason', () => {
  it('says rateLimited for a 429 or a rate-limit code anywhere in the cause chain', () => {
    const gateway = Object.assign(new Error('limit'), { code: 'rate-limit' });
    expect(aiErrorReason(new Error('wrapped', { cause: gateway }))).toBe('rateLimited');
    expect(aiErrorReason(Object.assign(new Error('429'), { statusCode: 429 }))).toBe('rateLimited');
  });

  it('says aiFailed for any other failure', () => {
    expect(aiErrorReason(Object.assign(new Error('down'), { code: 'gateway-error' }))).toBe(
      'aiFailed',
    );
    expect(aiErrorReason('not an error')).toBe('aiFailed');
  });

  it('reaches tRPC: a rate-limited model call is the rateLimited reason', async () => {
    await expect(caller.rateLimited()).rejects.toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      reason: 'rateLimited',
    });
  });
});

describe('limitAi', () => {
  const biz = (connectionId: string) => ({ orgId: 'biz', connectionId, userId: connectionId });
  beforeEach(() => {
    hits.clear();
    logError.mockClear();
  });

  it("counts a business's mailboxes together against its plan, by the business's key", async () => {
    await limitAi(biz('ann-box'));
    await limitAi(biz('bo-box'));
    await expect(limitAi(biz('ann-box'))).rejects.toMatchObject({ reason: 'rateLimited' });
    expect([...hits.keys()]).toEqual(['ratelimit:ai:business:biz']);
  });

  it("counts a mailbox on no business's domain against its user's plan", async () => {
    const solo = { orgId: null, connectionId: 'solo-box', userId: 'solo' };
    await limitAi(solo);
    await expect(limitAi(solo)).rejects.toMatchObject({ reason: 'rateLimited' });
    expect([...hits.keys()]).toEqual(['ratelimit:ai:user:solo']);
  });

  it('lets the work through when the count cannot be checked, logging the key each time', async () => {
    storeDown.value = true;
    try {
      await expect(limitAi(biz('ann-box'))).resolves.toBeUndefined();
      await expect(limitAi(biz('ann-box'))).resolves.toBeUndefined();
      expect(logError).toHaveBeenCalledTimes(2);
      expect(logError).toHaveBeenLastCalledWith(
        'ai limit unchecked',
        expect.objectContaining({ message: 'store down' }),
        undefined,
        expect.objectContaining({ path: 'ratelimit:ai:business:biz', org: 'biz', level: 'warn' }),
      );
    } finally {
      storeDown.value = false;
    }
  });
});
