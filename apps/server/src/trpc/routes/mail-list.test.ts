import { expect, it, vi } from 'vitest';

const page = { threads: [], nextPageToken: null };
const agent = {
  listThreadsWithSummaries: async () => page,
  rawListThreads: async () => ({ ...page, incomplete: true }),
  folderState: vi.fn(async () => ({ older: true, stuckSince: '2026-12-20T20:15:00.000Z' })),
};
let providerId = 'microsoft';
vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: async () => ({ id: 'box-1', userId: 'user-1', providerId }),
  getZeroAgent: async () => agent,
  getZeroDB: vi.fn(),
}));

const { mailRouter } = await import('./mail');
const { listThreads } = mailRouter.createCaller({
  c: { header: () => {}, var: {} },
  sessionUser: { id: 'user-1' },
} as never);

it('tells what is missing from a folder of a mailbox that keeps recent mail only', async () => {
  expect(await listThreads({ folder: 'inbox' })).toMatchObject({
    older: true,
    stuckSince: '2026-12-20T20:15:00.000Z',
  });
  expect(await listThreads({ folder: 'inbox', q: 'boat' })).toMatchObject({ incomplete: true });
  expect(agent.folderState).toHaveBeenCalledWith('inbox');
  agent.folderState.mockClear();
  providerId = 'google';
  expect(await listThreads({ folder: 'inbox' })).toEqual(page);
  expect(agent.folderState).not.toHaveBeenCalled();
});
