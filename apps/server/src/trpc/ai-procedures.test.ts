import { describe, expect, it, vi } from 'vitest';

const mailbox = { id: 'box-1', userId: 'user-1', email: 'a@acme.test' };
const work = { scope: { orgId: 'biz', connectionId: 'box-1', userId: 'user-1' }, perMinute: 5 };
const mailboxWork = vi.fn(async () => work);
const guardAi = vi.fn(async (_work: unknown, next: () => Promise<unknown>) => next());
vi.mock('../env', () => ({ env: {} }));
vi.mock('../lib/server-utils', () => ({
  getActiveConnection: async () => mailbox,
  getZeroDB: vi.fn(),
}));
vi.mock('../lib/ai-access', () => ({ mailboxWork, guardAi }));

const { aiConnectionProcedure, aiDriverProcedure, router } = await import('./trpc');

describe('AI procedures', () => {
  it.each([
    ['connection', aiConnectionProcedure],
    ['driver', aiDriverProcedure],
  ])(
    '%s: reads the mailbox work once, guards it, and gives the resolver its scope',
    async (_, p) => {
      mailboxWork.mockClear();
      guardAi.mockClear();
      const c = { header: () => {}, var: {} };
      const call = router({ q: p.query(({ ctx }) => ctx.aiScope) }).createCaller({
        c,
        sessionUser: { id: 'user-1' },
      } as never).q;
      expect(await call()).toEqual(work.scope);
      expect(mailboxWork).toHaveBeenCalledExactlyOnceWith(mailbox);
      expect(guardAi.mock.calls[0]?.[0]).toBe(work);
    },
  );
});
