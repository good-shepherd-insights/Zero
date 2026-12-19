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
vi.mock('../../../lib/ai/context', () => ({}));
const memory = await import('./memory');
const call = memory.rememberThread as unknown as (opts: unknown) => Promise<void>;
const ctx = { aiScope: { orgId: null, connectionId: 'box-a', userId: 'u' } };

describe('rememberThread', () => {
  it.each(['button', 'proactive'])('queues the thread in %s mode', async (mode) => {
    settings.memoryFacts = mode;
    await call({ ctx, input: { threadId: 't1' } });
    expect(rememberThread).toHaveBeenLastCalledWith('t1');
  });

  it('is refused when facts are off', async () => {
    settings.memoryFacts = 'off';
    rememberThread.mockClear();
    await expect(call({ ctx, input: { threadId: 't1' } })).rejects.toHaveProperty(
      'reason',
      'aiDisabled',
    );
    expect(rememberThread).not.toHaveBeenCalled();
  });
});

describe('forgetMemory', () => {
  it("forgets the caller's active mailbox", async () => {
    const call = memory.forgetMemory as unknown as (opts: unknown) => Promise<void>;
    await call({ ctx: { activeConnection: { id: 'box-a' } } });
    expect(forgetMemory).toHaveBeenCalledWith('box-a');
  });
});
