import { beforeEach, describe, expect, it, vi } from 'vitest';

const clearChatData = vi.fn();
const idFromName = vi.fn((name: string) => `id:${name}`);
const get = vi.fn(() => ({ clearChatData }));

vi.mock('./context-dev', () => ({ parseFileToMarkdown: vi.fn() }));
vi.mock('../env', () => ({ env: { ZERO_AGENT: { idFromName, get } } }));

const { clearMailboxChatData } = await import('./chat-attachments');

describe('clearMailboxChatData', () => {
  beforeEach(() => vi.clearAllMocks());

  it('clears only the named mailbox chat agent', async () => {
    await clearMailboxChatData('mailbox-1');
    expect(idFromName.mock.calls).toEqual([['mailbox-1']]);
    expect(get.mock.calls).toEqual([['id:mailbox-1']]);
    expect(clearChatData).toHaveBeenCalledTimes(1);
  });
});
