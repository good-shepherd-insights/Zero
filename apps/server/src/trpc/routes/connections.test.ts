import { describe, expect, it, vi } from 'vitest';

const deleteConnection = vi.fn();
const clearMailboxChatData = vi.fn();
const forgetMemory = vi.fn();

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/chat-attachments', () => ({ clearMailboxChatData }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: async () => ({ id: 'mine' }),
  getZeroAgent: async () => ({ forgetMemory }),
  getZeroDB: async () => ({
    findUserConnection: async (id: string) => (id === 'mine' ? { id } : undefined),
    deleteConnection,
    updateUser: vi.fn(),
  }),
}));

const { connectionsRouter } = await import('./connections');
const caller = connectionsRouter.createCaller({ sessionUser: { id: 'user-1' } } as never);

describe('connections.delete', () => {
  it("refuses another user's mailbox and leaves its chat data alone", async () => {
    await expect(caller.delete({ connectionId: 'theirs' })).rejects.toHaveProperty(
      'reason',
      'mailboxNotFound',
    );
    expect(deleteConnection).not.toHaveBeenCalled();
    expect(clearMailboxChatData).not.toHaveBeenCalled();
    expect(forgetMemory).not.toHaveBeenCalled();
  });

  it('deletes the caller’s own mailbox', async () => {
    await caller.delete({ connectionId: 'mine' });
    expect(deleteConnection).toHaveBeenCalledWith('mine');
    expect(clearMailboxChatData).toHaveBeenCalledWith('mine');
    expect(forgetMemory).toHaveBeenCalledOnce();
  });
});
