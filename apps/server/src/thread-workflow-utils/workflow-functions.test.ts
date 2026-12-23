import { beforeEach, describe, expect, it, vi } from 'vitest';

const getByIds = vi.fn();
const upsert = vi.fn();
const run = vi.fn();
const getUserLabels = vi.fn();
const getEmailAliases = vi.fn();
const createDraft = vi.fn();
vi.mock('../env', () => ({
  env: { VECTORIZE_MESSAGE: { getByIds, upsert }, AI: { run }, AI_GATEWAY_ID: 'gw' },
}));
vi.mock('./index', () => ({}));
vi.mock('../lib/ai-models', () => ({
  aiModels: { embeddings: '@cf/x/y' },
  aiText: vi.fn(),
  countModelCall: async () => {},
  gatewayFor: (scope: { connectionId: string }, task: string) => ({ id: 'gw', task, scope }),
}));
vi.mock('../lib/server-utils', () => ({
  getZeroAgent: async () => ({ getUserLabels, getEmailAliases, createDraft }),
}));
vi.mock('../lib/prompt-store', () => ({}));
vi.mock('../lib/mail-providers', () => ({}));

const { workflowFunctions } = await import('./workflow-functions');
const { shouldGenerateDraft } = await vi.importActual<typeof import('./index')>('./index');
const { getEmbeddingVector } = await import('../pipelines.effect');

const scope = { orgId: 'org-a', connectionId: 'mailbox-a', userId: 'user-a', ourAi: true as const };
const context = (results: [string, unknown][] = []) =>
  ({
    connectionId: 'mailbox-a',
    scope,
    threadId: 't1',
    thread: { messages: [{ id: 'm1' }, { id: 'm2' }] },
    results: new Map(results),
  }) as never;

beforeEach(() => vi.resetAllMocks());

// Each rejection below fails its workflow step; liveRunStatus then retries the run.
describe('AI workflow steps fail loudly instead of returning empty results', () => {
  it('fails the step when Vectorize cannot say which messages exist', async () => {
    getByIds.mockRejectedValue(new Error('vectorize down'));
    await expect(workflowFunctions.findMessagesToVectorize(context())).rejects.toThrow();
  });

  it('saves the messages that vectorized, then fails the step for the rest', async () => {
    run.mockResolvedValueOnce({ data: [[1]] }).mockRejectedValueOnce(new Error('model down'));
    const items = ['m1', 'm2'].map((messageId) => ({ messageId, threadId: 't1', text: 'hi' }));
    await expect(
      workflowFunctions.upsertEmbeddings(context([['vectorize-messages', { items }]])),
    ).rejects.toThrow('1 message(s) could not be vectorized');
    expect(upsert).toHaveBeenCalledWith([expect.objectContaining({ values: [1] })]);
  });

  it('embeds the message text itself, with no summary model call', async () => {
    const message = { id: 'm1', decodedBody: '<p>Your invoice is attached.</p>', subject: 'Bill' };
    const { items } = (await workflowFunctions.vectorizeMessages(
      context([['find-messages-to-vectorize', { messagesToVectorize: [message] }]]),
    )) as { items: { text: string }[] };
    expect(items).toMatchObject([{ messageId: 'm1', threadId: 't1' }]);
    expect(items[0].text).toContain('Your invoice is attached.');
    expect(run).not.toHaveBeenCalled();
  });

  it('fails the step when the mailbox labels cannot be read', async () => {
    getUserLabels.mockRejectedValue(new Error('mailbox busy'));
    await expect(workflowFunctions.getUserLabels(context())).rejects.toThrow('mailbox busy');
  });

  it('throws when the embedding model fails or returns no vector', async () => {
    run.mockRejectedValueOnce(new Error('model down')).mockResolvedValueOnce({ data: [] });
    await expect(getEmbeddingVector('hello', scope)).rejects.toThrow('model down');
    await expect(getEmbeddingVector('hello', scope)).rejects.toThrow('no vector');
    expect(await getEmbeddingVector('  ', scope)).toBeNull();
  });
});

describe('a mailbox with several addresses', () => {
  const foundConnection = { id: 'mailbox-a', email: 'Me@biz.test' };
  const mail = { sender: { email: 'friend@else.test' }, subject: 'Q', references: '' };
  beforeEach(() => {
    getEmailAliases.mockResolvedValue([{ email: 'me@biz.test' }, { email: 'Sales@biz.test' }]);
  });

  it('copies none of them on its draft, and leaves the sender to the mailbox', async () => {
    const cc = ['ME@biz.test', 'sales@biz.test', 'boss@else.test'].map((email) => ({ email }));
    createDraft.mockResolvedValue({ id: 'd1' });
    await workflowFunctions.createDraft({
      connectionId: 'mailbox-a',
      threadId: 't1',
      foundConnection,
      thread: { messages: [{ ...mail, cc }] },
      results: new Map([['generate-draft-content', { draftContent: 'Hi' }]]),
    } as never);
    const [draft] = createDraft.mock.calls[0]!;
    expect(draft.cc).toBe('boss@else.test');
    expect(draft.fromEmail).toBeNull();
  });

  it('drafts no answer to its own mail, from whichever address', async () => {
    const drafts = (email: string) =>
      shouldGenerateDraft(
        { messages: [{ ...mail, sender: { email } }] } as never,
        foundConnection as never,
      );
    expect(await drafts('sales@biz.test')).toBe(false);
    expect(await drafts('mailer-daemon@biz.test')).toBe(false);
    expect(await drafts('friend@else.test')).toBe(true);
    getEmailAliases.mockRejectedValue(new Error('down'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(await drafts('me@biz.test')).toBe(false);
  });
});
