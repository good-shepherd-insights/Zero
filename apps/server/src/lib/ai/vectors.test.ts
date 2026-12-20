import { describe, expect, it, vi } from 'vitest';

const store = new Map<string, VectorizeVector>();
const VECTORIZE = {
  getByIds: async (ids: string[]) => ids.flatMap((id) => store.get(id) ?? []),
  upsert: async (vectors: VectorizeVector[]) => vectors.forEach((v) => store.set(v.id, v)),
};
vi.mock('../../env', () => ({ env: { VECTORIZE } }));
vi.mock('../../pipelines.effect', () => ({
  appendSecurePrompt: (s: string) => s,
  getEmbeddingVector: async () => [0.1, 0.2],
}));
vi.mock('../../thread-workflow-utils/index', () => ({}));
vi.mock('../ai-models', () => ({ aiModels: {}, aiText: async () => null }));
vi.mock('../server-utils', () => ({}));
vi.mock('../prompt-store', () => ({}));
vi.mock('../mail-providers', () => ({}));

const { ownMetadata, vectorId } = await import('./vectors');
const { workflowFunctions } = await import('../../thread-workflow-utils/workflow-functions');

describe('vectorId', () => {
  it('is fixed, fits the 64-byte Vectorize id limit, and differs per mailbox', async () => {
    const id = await vectorId('mailbox-a', 'm'.repeat(300));
    expect(id).toBe(await vectorId('mailbox-a', 'm'.repeat(300)));
    expect(new TextEncoder().encode(id).length).toBe(64);
    expect(await vectorId('mailbox-b', 'm'.repeat(300))).not.toBe(id);
    // The parts can't run together into another mailbox's id.
    expect(await vectorId('a', 'bc')).not.toBe(await vectorId('ab', 'c'));
  });

  it("reads metadata only from the mailbox's own vector", () => {
    const vector = { id: 'x', values: [], metadata: { connection: 'mailbox-a' } };
    expect(ownMetadata(vector, 'mailbox-a')).toEqual({ connection: 'mailbox-a' });
    expect(ownMetadata(vector, 'mailbox-b')).toBeUndefined();
  });
});

describe('thread summaries across mailboxes with the same thread id', () => {
  const run = (connectionId: string, summary?: string) => {
    const context = {
      connectionId,
      threadId: 't-shared',
      thread: { messages: [{ id: 'm-last' }] },
      results: new Map([['generate-thread-summary', { summary }]]),
    };
    return context as never;
  };

  it("never lets one mailbox read or overwrite the other's summary", async () => {
    await workflowFunctions.upsertThreadSummary(run('mailbox-a', 'A private summary'));
    expect(await workflowFunctions.checkExistingSummary(run('mailbox-b'))).toEqual({
      existingSummary: null,
    });
    await workflowFunctions.upsertThreadSummary(run('mailbox-b', 'B private summary'));
    expect(await workflowFunctions.checkExistingSummary(run('mailbox-a'))).toEqual({
      existingSummary: { summary: 'A private summary', lastMsg: 'm-last' },
    });
    expect(store.size).toBe(2);
  });
});
