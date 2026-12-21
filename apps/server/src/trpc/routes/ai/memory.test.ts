import { describe, expect, it, vi } from 'vitest';

const rememberThread = vi.fn();
const forgetMemory = vi.fn();
const settings = { memoryFacts: 'button' };
vi.mock('../../trpc', () => {
  const handler = {
    input: () => handler,
    query: (fn: unknown) => fn,
    mutation: (fn: unknown) => fn,
  };
  return { activeConnectionProcedure: handler, aiConnectionProcedure: handler };
});
vi.mock('../../../lib/ai-access', () => ({ getUserAiSettings: async () => settings }));
vi.mock('../../../lib/server-utils', () => ({
  getZeroAgent: async (id: string) => ({ rememberThread, forgetMemory: () => forgetMemory(id) }),
  withDb: vi.fn(),
}));
vi.mock('../../../lib/ai/context', () => ({
  contextConfig: { memory: { keyMaxChars: 80, maxFacts: 200 } },
}));
vi.mock('./sharing', () => ({}));
vi.mock('../../../lib/ai/context/shared', () => ({}));
const memory = await import('./memory');
const call = memory.rememberThread as unknown as (opts: unknown) => Promise<void>;
const ctx = { aiScope: { orgId: null, connectionId: 'box-a', userId: 'u', ourAi: true as const } };

describe('rememberThread', () => {
  it.each(['button', 'proactive', 'off'])(
    'queues the thread unless facts are off: %s',
    async (mode) => {
      settings.memoryFacts = mode;
      rememberThread.mockClear();
      const run = call({ ctx, input: { threadId: 't1' } });
      if (mode === 'off') await expect(run).rejects.toHaveProperty('reason', 'aiDisabled');
      else await run;
      expect(rememberThread.mock.calls).toEqual(mode === 'off' ? [] : [['t1']]);
    },
  );
});

describe('forgetMemory', () => {
  it("forgets the caller's active mailbox", async () => {
    const call = memory.forgetMemory as unknown as (opts: unknown) => Promise<void>;
    await call({ ctx: { activeConnection: { id: 'box-a' } } });
    expect(forgetMemory).toHaveBeenCalledWith('box-a');
  });
});
