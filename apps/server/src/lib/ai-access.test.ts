import { initTRPC, TRPCError } from '@trpc/server';
import { describe, expect, it, vi } from 'vitest';

const settings = vi.hoisted(() => ({ value: null as unknown }));
vi.mock('./server-utils', () => ({
  getZeroDB: async () => ({ findUserSettings: async () => settings.value }),
}));
vi.mock('../db', () => ({ createDb: vi.fn() }));
vi.mock('../env', () => ({ env: {} }));

const { AI_DISABLED_MESSAGE, AI_FAILED_MESSAGE, guardAi } = await import('./ai-access');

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
    works: ai.mutation(() => 'drafted'),
  })
  .createCaller({});

describe('guardAi', () => {
  it('turns a failed model call into one plain message, keeping the cause', async () => {
    await expect(caller.modelDown()).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      message: AI_FAILED_MESSAGE,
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
        message: AI_DISABLED_MESSAGE,
      });
    } finally {
      settings.value = null;
    }
  });
});
