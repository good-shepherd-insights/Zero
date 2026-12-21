import { describe, expect, it, vi } from 'vitest';

const rememberThread = vi.fn();
const forgetMemory = vi.fn();
const factSources = vi.fn(async (ids: string[]) =>
  ids.map((threadId) => ({ threadId, sender: 'ann@x.test', date: 5 })),
);
const facts = [
  { key: 'a', fact: 'A', threadId: 't1' },
  { key: 'b', fact: 'B', threadId: null },
];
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
  getZeroAgent: async (id: string) => ({
    rememberThread,
    factSources,
    forgetMemory: () => forgetMemory(id),
  }),
  withDb: vi.fn(),
}));
vi.mock('../../../lib/ai/context', () => ({
  contextConfig: { memory: { keyMaxChars: 80, maxFacts: 200 } },
  mailboxMemoryStore: () => ({ list: async () => facts }),
}));
vi.mock('./sharing', () => ({
  scoped: (_ctx: unknown, run: (db: unknown, scope: unknown) => unknown) =>
    run('db', { connectionId: 'box-a' }),
}));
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

describe('memoryFacts', () => {
  it("gives each drawn fact its thread's sender and date, and asks once per thread", async () => {
    const list = memory.memoryFacts as unknown as (opts: unknown) => Promise<unknown>;
    expect(await list({ ctx: {} })).toEqual([
      { ...facts[0], from: { sender: 'ann@x.test', date: 5 } },
      { ...facts[1], from: undefined },
    ]);
    expect(factSources).toHaveBeenCalledWith(['t1']);
  });
});
