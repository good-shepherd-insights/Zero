import { initTRPC, TRPCError } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('./server-utils', () => ({
  getZeroDB: async () => ({ findUserSettings: async () => settings.value }),
}));
vi.mock('../db', () => ({ createDb: vi.fn() }));
vi.mock('../env', () => ({ env: {} }));

const { aiErrorReason, guardAi } = await import('./ai-access');

const t = initTRPC.create();
const ai = t.procedure.use(({ next }) => guardAi('user-1', next));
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
