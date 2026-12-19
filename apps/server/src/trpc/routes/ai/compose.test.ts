import { describe, expect, it, vi } from 'vitest';

const generateText = vi.fn(async () => ({ text: 'draft' }));
const contextFor = vi.fn(async () => 'KNOWN CONTEXT');
vi.mock('ai', () => ({ generateText, isStepCount: () => () => false }));
vi.mock('../../../lib/ai/context', () => ({ contextFor }));
vi.mock('../../../lib/server-utils', () => ({
  withDb: (run: (db: unknown) => unknown) => run('db'),
}));
vi.mock('../../../lib/prompt-store', () => ({ getPrompt: async () => 'COMPOSE PROMPT' }));
vi.mock('../../../services/writing-style-service', () => ({
  getWritingStyleMatrixForConnectionId: async () => null,
}));
vi.mock('../../../routes/agent/tools', () => ({ webSearchTools: () => ({}) }));
vi.mock('../../../lib/ai-models', () => ({ modelFor: () => 'model' }));
vi.mock('../../trpc', () => ({
  aiConnectionProcedure: { input: () => ({ mutation: () => ({}) }) },
}));
const { composeEmail } = await import('./compose');

describe('composeEmail', () => {
  it("gives the model the mailbox's context, searched with the user's request", async () => {
    const scope = { orgId: null, connectionId: 'box-a', userId: 'u' };
    await composeEmail({ prompt: 'reply about the invoice', username: 'Ann', scope });
    expect(contextFor).toHaveBeenCalledWith('db', scope, 'compose', {
      query: 'reply about the invoice',
    });
    const [{ messages }] = generateText.mock.calls[0] as unknown as [
      { messages: { content: string }[] },
    ];
    expect(messages[0].content).toContain('KNOWN CONTEXT');
  });
});
