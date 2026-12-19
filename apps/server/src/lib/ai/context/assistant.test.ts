import { describe, expect, it, vi } from 'vitest';

const contextFor = vi.fn(async () => 'KNOWN');
vi.mock('.', () => ({ contextFor }));
vi.mock('../../server-utils', () => ({ withDb: (run: (db: unknown) => unknown) => run('db') }));
const { assistantContext } = await import('./assistant');

describe('assistantContext', () => {
  it("searches the mailbox's memory with the user's last message and the open thread", async () => {
    const scope = { orgId: null, connectionId: 'box-a', userId: 'u' };
    const text = (role: 'user' | 'assistant', t: string) => ({
      id: t,
      role,
      parts: [{ type: 'text' as const, text: t }],
    });
    const messages = [
      text('user', 'old ask'),
      text('assistant', 'reply'),
      text('user', 'the invoice?'),
    ];
    expect(await assistantContext(scope, messages, 't1')).toBe('KNOWN');
    expect(contextFor).toHaveBeenCalledWith('db', scope, 'assistant', {
      query: 'the invoice?',
      threadId: 't1',
    });
  });
});
