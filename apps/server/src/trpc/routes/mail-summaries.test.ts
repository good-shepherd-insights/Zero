import { describe, expect, it, vi } from 'vitest';

const getThreadListSummaries = vi.fn(async (ids: string[]) => ids.map(() => null));
const getZeroAgent = vi.fn(async () => ({ getThreadListSummaries }));
vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: async () => ({ id: 'box-1', userId: 'user-1' }),
  getZeroAgent,
  getZeroDB: vi.fn(),
}));

const { mailRouter } = await import('./mail');
const threadSummaries = mailRouter.createCaller({
  c: { header: () => {}, var: {} },
  sessionUser: { id: 'user-1' },
} as never).threadSummaries;

describe('mail.threadSummaries', () => {
  it("reads a page of threads in one call to the active mailbox's driver", async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `t${i}`);
    expect(await threadSummaries({ ids })).toHaveLength(20);
    expect(getZeroAgent).toHaveBeenCalledExactlyOnceWith('box-1');
    expect(getThreadListSummaries).toHaveBeenCalledExactlyOnceWith(ids);
  });

  it('refuses more ids than a list page holds', async () => {
    getThreadListSummaries.mockClear();
    const ids = Array.from({ length: 21 }, (_, i) => `t${i}`);
    await expect(threadSummaries({ ids })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(getThreadListSummaries).not.toHaveBeenCalled();
  });
});
