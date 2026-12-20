import { beforeEach, describe, expect, it, vi } from 'vitest';

const store = new Map<string, VectorizeVector>();
const queries: VectorizeQueryOptions[] = [];
const VECTORIZE_MESSAGE = {
  getByIds: async (ids: string[]) => ids.flatMap((id) => store.get(id) ?? []),
  upsert: async (vectors: VectorizeVector[]) => vectors.forEach((v) => store.set(v.id, v)),
  deleteByIds: async (ids: string[]) => ids.forEach((id) => store.delete(id)),
  // Like an index with no metadata index on `connection`: the filter is recorded, not applied.
  query: async (_values: number[], options: VectorizeQueryOptions) => {
    queries.push(options);
    return { matches: [...store.values()].map((v) => ({ ...v, score: 1 })), count: store.size };
  },
};
vi.mock('../../env', () => ({ env: { VECTORIZE_MESSAGE } }));
vi.mock('../../pipelines.effect', () => ({
  getEmbeddingVector: async (text: string) => (text === 'boom' ? Promise.reject() : [0.1]),
}));

const { meaningIndex } = await import('./meaning');
const scope = (connectionId: string) => ({
  orgId: null,
  connectionId,
  userId: 'u',
  ourAi: true as const,
});
const a = meaningIndex(scope('box-a'));
const b = meaningIndex(scope('box-b'));

beforeEach(() => {
  store.clear();
  queries.length = 0;
});

describe('meaning index', () => {
  it("filters every query on its mailbox and drops another mailbox's hits", async () => {
    await a.upsert([{ messageId: 'm1', threadId: 't1', text: 'invoice' }]);
    await b.upsert([{ messageId: 'm1', threadId: 't9', text: 'invoice' }]);
    expect(store.size).toBe(2);
    expect(await a.query('invoice', 5)).toEqual([{ messageId: 'm1', threadId: 't1', score: 1 }]);
    expect(queries[0]).toMatchObject({ topK: 5, filter: { connection: 'box-a' } });
  });

  it('saves what embeds, counts what failed, and reports only its own missing ids', async () => {
    const result = await a.upsert([
      { messageId: 'm1', threadId: 't1', text: 'ok' },
      { messageId: 'm2', threadId: 't1', text: 'boom' },
    ]);
    expect(result).toEqual({ failed: 1 });
    expect(await a.missing(['m1', 'm2'])).toEqual(['m2']);
    expect(await b.missing(['m1'])).toEqual(['m1']);
  });

  it("removes only its own mailbox's vectors", async () => {
    await a.upsert([{ messageId: 'm1', threadId: 't1', text: 'x' }]);
    await b.upsert([{ messageId: 'm1', threadId: 't1', text: 'x' }]);
    await b.remove(['m1']);
    expect(await a.missing(['m1'])).toEqual([]);
    expect(await b.missing(['m1'])).toEqual(['m1']);
  });
});
