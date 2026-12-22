import { beforeEach, describe, expect, it, vi } from 'vitest';

const deleteConnection = vi.fn();
const endLogin = vi.fn();
const scheduleWipe = vi.fn();
const mailboxesKeptByBusiness = vi.fn(async () => [] as string[]);

const saveProfile = vi.fn();
const readSenderName = vi.fn();
const getZeroAgent = vi.fn(async () => ({ scheduleWipe, readSenderName }));

vi.mock('../../env', () => ({ env: { prompts_storage: { delete: vi.fn() } } }));
vi.mock('../../lib/mailbox-profile', async (original) => ({
  ...(await original<object>()),
  saveProfile,
}));
vi.mock('../../lib/rate-limit-store', async (original) => ({
  ...(await original<object>()),
  durableObjectStore: { limit: async () => ({ success: true, limit: 1, remaining: 1, reset: 0 }) },
}));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/oauth-login', () => ({ endLogin }));
vi.mock('../../lib/teams/leave', () => ({ mailboxesKeptByBusiness }));
vi.mock('../../lib/server-utils', () => ({
  withDb: (run: (db: unknown) => unknown) => run({}),
  withFreshDb: (run: (db: unknown) => unknown) => run({}),
  getActiveConnection: async () => ({ id: 'mine' }),
  getZeroAgent,
  getZeroDB: async () => ({
    findUserConnection: async (id: string) =>
      ({ mine: { id, providerId: 'cloudflare' }, gmail: { id, providerId: 'google' } })[id],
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
const caller = connectionsRouter.createCaller({
  sessionUser: { id: 'user-1' },
  c: { res: new Response() },
} as never);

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
    expect(endLogin).toHaveBeenCalledWith(expect.objectContaining({ id: 'mine' }));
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

describe('connections.setName', () => {
  beforeEach(() => vi.clearAllMocks());

  it("refuses another user's mailbox, and one whose provider keeps the name", async () => {
    await expect(caller.setName({ connectionId: 'theirs', name: 'X' })).rejects.toHaveProperty(
      'reason',
      'mailboxNotFound',
    );
    await expect(caller.setName({ connectionId: 'gmail', name: 'X' })).rejects.toHaveProperty(
      'reason',
      'mailboxLacksFeature',
    );
    expect(saveProfile).not.toHaveBeenCalled();
  });

  it('saves the name cleaned and tells the open mailbox, even one waiting to be reconnected', async () => {
    expect(await caller.setName({ connectionId: 'mine', name: ' Ann\r\n"Lee" ' })).toEqual({
      name: 'Ann Lee',
    });
    expect(saveProfile).toHaveBeenCalledWith('mine', 'user-1', { name: 'Ann Lee' });
    // Signing in would fail for one waiting to be reconnected.
    expect(getZeroAgent).toHaveBeenCalledWith('mine', { initializeAuth: false });
    expect(readSenderName).toHaveBeenCalledOnce();
    for (const name of [' "" ', '\u200d', 'x'.repeat(101)])
      await expect(caller.setName({ connectionId: 'mine', name })).rejects.toThrow();
    expect(saveProfile).toHaveBeenCalledOnce();
  });
});
