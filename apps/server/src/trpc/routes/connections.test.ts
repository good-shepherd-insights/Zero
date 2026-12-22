import { describe, expect, it, vi } from 'vitest';

const deleteConnection = vi.fn();
const endLogin = vi.fn();
const scheduleWipe = vi.fn();
const mailboxesKeptByBusiness = vi.fn(async () => [] as string[]);

vi.mock('../../env', () => ({ env: { prompts_storage: { delete: vi.fn() } } }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/oauth-login', () => ({ endLogin }));
vi.mock('../../lib/teams/leave', () => ({ mailboxesKeptByBusiness }));
vi.mock('../../lib/server-utils', () => ({
  withDb: (run: (db: unknown) => unknown) => run({}),
  withFreshDb: (run: (db: unknown) => unknown) => run({}),
  getActiveConnection: async () => ({ id: 'mine' }),
  getZeroAgent: async () => ({ scheduleWipe }),
  getZeroDB: async () => ({
    findUserConnection: async (id: string) => (id === 'mine' ? { id } : undefined),
    deleteConnection,
    updateUser: vi.fn(),
  }),
}));

const { connectionsRouter } = await import('./connections');
const caller = connectionsRouter.createCaller({ sessionUser: { id: 'user-1' } } as never);

describe('connections.delete', () => {
  it("refuses another user's mailbox and leaves its login alone", async () => {
    await expect(caller.delete({ connectionId: 'theirs' })).rejects.toHaveProperty(
      'reason',
      'mailboxNotFound',
    );
    expect(deleteConnection).not.toHaveBeenCalled();
    expect(endLogin).not.toHaveBeenCalled();
    expect(scheduleWipe).not.toHaveBeenCalled();
  });

  it("refuses a member their business's mailbox, before anything is queued", async () => {
    mailboxesKeptByBusiness.mockResolvedValueOnce(['mine']);
    await expect(caller.delete({ connectionId: 'mine' })).rejects.toHaveProperty(
      'reason',
      'businessKeepsMailbox',
    );
    expect(scheduleWipe).not.toHaveBeenCalled();
    expect(deleteConnection).not.toHaveBeenCalled();
  });

  it('deletes the caller’s own mailbox', async () => {
    await caller.delete({ connectionId: 'mine' });
    expect(deleteConnection).toHaveBeenCalledWith('mine');
    expect(endLogin).toHaveBeenCalledWith({ id: 'mine' });
    expect(scheduleWipe).toHaveBeenCalledOnce();
    // Queued first, so a crash after the row goes can't leave the mail behind.
    expect(scheduleWipe.mock.invocationCallOrder[0]).toBeLessThan(
      deleteConnection.mock.invocationCallOrder[0]!,
    );
  });
});
