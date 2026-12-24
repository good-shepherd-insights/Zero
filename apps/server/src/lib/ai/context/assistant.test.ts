import { describe, expect, it, vi } from 'vitest';

const contextFor = vi.fn(async () => 'KNOWN');
vi.mock('.', () => ({ contextFor }));
vi.mock('../../prompts', () => ({ AiChatPrompt: () => 'RULES' }));
vi.mock('../../server-utils', () => ({ withDb: (run: (db: unknown) => unknown) => run('db') }));
const { assistantSystem } = await import('./assistant');

describe('assistantSystem', () => {
  it("adds the mailbox's memory, searched with the user's last message and the open thread", async () => {
    const scope = { orgId: null, connectionId: 'box-a', userId: 'u' };
    const messages = (['user', 'assistant', 'user'] as const).map((role, i) => ({
      id: `${i}`,
      role,
      parts: [{ type: 'text' as const, text: ['old ask', 'reply', 'the invoice?'][i] }],
    }));
    expect(await assistantSystem(scope, messages, { threadId: 't1' })).toBe('RULES\n\nKNOWN');
    expect(contextFor).toHaveBeenCalledWith('db', scope, 'assistant', {
      query: 'the invoice?',
      threadId: 't1',
    });
  });

  it('tells the assistant a line that starts with a thread can be opened with its thread tools', async () => {
    const { AiChatPrompt } = await vi.importActual<typeof import('../../prompts')>('../../prompts');
    expect(AiChatPrompt({})).toContain(
      'Read a thread with getThreadSummary before answering about it or replying to it; getThread only shows it to the user as a card.',
    );
  });
});
