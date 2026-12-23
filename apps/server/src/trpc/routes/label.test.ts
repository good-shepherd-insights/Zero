import { expect, it, vi } from 'vitest';

const labels = [
  { id: 'jobs', name: 'Jobs', type: 'user' },
  { id: 'kent', name: 'Kent/Quotes', type: 'user' },
  { id: 'old', name: 'Old', type: 'user' },
  { id: 'old-tag', name: 'old', type: 'user' }, // made elsewhere
];
const agent = {
  getUserLabels: async () => labels,
  createLabel: vi.fn(),
  updateLabel: vi.fn(),
  deleteLabel: vi.fn(),
};
vi.mock('../../lib/server-utils', () => ({ getZeroAgent: async () => agent }));
vi.mock('../trpc', async () => {
  const { initTRPC } = await import('@trpc/server');
  const t = initTRPC.create();
  return {
    router: t.router,
    activeDriverProcedure: t.procedure,
    createRateLimiterMiddleware: () => t.middleware(({ next }) => next()),
  };
});

const { labelsRouter } = await import('./label');
const caller = labelsRouter.createCaller({ activeConnection: { id: 'c' } } as never);
const taken = { reason: 'labelNameTaken', params: { name: 'Jobs' } };

it('refuses a new label with a name in the list, in any capitals', async () => {
  await expect(caller.create({ name: ' jobs ' })).rejects.toMatchObject(taken);
  expect(agent.createLabel).not.toHaveBeenCalled();
  await caller.create({ name: 'Quotes' }); // the one in the list is inside Kent
  expect(agent.createLabel).toHaveBeenCalledOnce();
});

it("refuses another label's name, but not a label's own", async () => {
  await expect(caller.update({ id: 'old', name: 'Jobs' })).rejects.toMatchObject(taken);
  expect(agent.updateLabel).not.toHaveBeenCalled();
  const color = { backgroundColor: '#fff', textColor: '#000' };
  await caller.update({ id: 'jobs', name: 'Jobs', color });
  await caller.update({ id: 'jobs', name: 'JOBS' });
  await caller.update({ id: 'old', name: 'Old', color }); // there were two already
  expect(agent.updateLabel).toHaveBeenCalledTimes(3);
});

it('says why the mailbox refused to rename or delete a label', async () => {
  const params = { name: 'Old', max: 1000 };
  const refused = { refused: 'labelOnTooMany', params };
  agent.updateLabel.mockResolvedValueOnce(refused);
  agent.deleteLabel.mockResolvedValueOnce(refused);
  const told = { reason: 'labelOnTooMany', params };
  await expect(caller.update({ id: 'old', name: 'New' })).rejects.toMatchObject(told);
  await expect(caller.delete({ id: 'old' })).rejects.toMatchObject(told);
  await caller.delete({ id: 'old' });
});

it('passes on that the list cannot be read', async () => {
  vi.spyOn(agent, 'getUserLabels').mockRejectedValueOnce(new Error('signed out'));
  await expect(caller.create({ name: 'New' })).rejects.toThrow('signed out');
});
