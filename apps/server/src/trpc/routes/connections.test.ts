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

const stop = vi.fn(async () => true);
const stopRenewal = vi.fn(async (_ids: string[]) => stop);
vi.mock('../../lib/mail-providers/aiinbx-links', async (actual) => ({
  ...(await actual<typeof import('../../lib/mail-providers/aiinbx-links')>()),
  stopRenewal: (ids: string[]) => stopRenewal(ids),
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
    expect(stopRenewal).not.toHaveBeenCalled();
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
    expect(await caller.delete({ connectionId: 'mine' })).toEqual({ renews: false });
    expect(deleteConnection).toHaveBeenCalledWith('mine');
    expect(endLogin).toHaveBeenCalledWith({ id: 'mine' });
    expect(scheduleWipe).toHaveBeenCalledOnce();
    // Queued first, so a crash after the row goes can't leave the mail behind.
    expect(scheduleWipe.mock.invocationCallOrder[0]).toBeLessThan(
      deleteConnection.mock.invocationCallOrder[0]!,
    );
    // Who pays is read while the row says so; the plan is canceled only once the row is gone.
    const [read, deleted, canceled] = [stopRenewal, deleteConnection, stop].map(
      (step) => step.mock.invocationCallOrder[0]!,
    );
    expect(read).toBeLessThan(deleted!);
    expect(deleted).toBeLessThan(canceled!);
  });

  it('deletes it though billing is down, and says its plan still renews', async () => {
    deleteConnection.mockClear();
    stop.mockRejectedValueOnce(new Error('down'));
    expect(await caller.delete({ connectionId: 'mine' })).toEqual({ renews: true });
    expect(deleteConnection).toHaveBeenCalledWith('mine');
  });

  it('cancels nothing when the rows stay', async () => {
    stop.mockClear();
    const { removeMailboxesAndPlans } = await import('../../lib/remove-mailbox-plans');
    expect(await removeMailboxesAndPlans(['mine'], async () => false)).toEqual({ renews: false });
    await expect(
      removeMailboxesAndPlans(['mine'], () => Promise.reject(new Error('refused'))),
    ).rejects.toThrow('refused');
    expect(stop).not.toHaveBeenCalled();
  });
});
