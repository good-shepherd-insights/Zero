// The plan limit and the account ceiling under parallel load, through the real RateLimiter
// object on SQLite: callers arriving together must not all pass.
import { sqliteStorage } from './testing/sqlite-storage';
import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

const objects = vi.hoisted(() => new Map<string, unknown>());
vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      public ctx: unknown,
      public env: unknown,
    ) {}
  },
}));
vi.mock('../env', () => ({
  env: {
    AI_GATEWAY_ID: 'gw',
    RATE_LIMITER: {
      idFromName: (name: string) => name,
      // One object per key, as Durable Objects are.
      get: (name: string) => objects.get(name) ?? objects.set(name, limiter()).get(name),
    },
  },
}));
vi.mock('./server-utils', () => ({ withDb: async (run: (db: unknown) => unknown) => run({}) }));
vi.mock('./usage', () => ({ aiPerMinuteOf: async () => 7 }));

const { RateLimiter } = await import('../routes/rate-limiter');
const { limitAi } = await import('./ai-access');
const { aiModels, countModelCall } = await import('./ai-models');
import limits from './ai-limits.json';

function limiter() {
  const db = new DatabaseSync(':memory:');
  const storage = sqliteStorage(() => db);
  const ctx = {
    storage: {
      sql: { exec: storage.exec },
      transactionSync: storage.transaction,
      setAlarm: async () => {},
      deleteAll: async () => {},
    },
  };
  return new RateLimiter(ctx as never, {} as never);
}

const passed = async (calls: Promise<unknown>[]) =>
  (await Promise.allSettled(calls)).filter((r) => r.status === 'fulfilled').length;

describe('AI limits under parallel load', () => {
  it("passes exactly the plan's aiPerMinute when 50 units of a business's work arrive at once", async () => {
    const scope = { orgId: 'biz', connectionId: 'box', userId: 'u' };
    expect(await passed(Array.from({ length: 50 }, () => limitAi(scope)))).toBe(7);
  });

  it("passes exactly a model's account ceiling when 50 calls arrive at once, across orgs", async () => {
    const model = aiModels.assistant.model;
    const ceiling = (limits.accountPerMinute as Record<string, number>)[model]!;
    const calls = Array.from({ length: 50 }, (_, i) =>
      countModelCall(model, { orgId: `org-${i % 5}`, connectionId: `box-${i}`, userId: 'u' }),
    );
    expect(ceiling).toBeLessThan(50);
    expect(await passed(calls)).toBe(ceiling);
  });
});
