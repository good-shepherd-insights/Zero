import { describe, expect, it, vi } from 'vitest';

vi.mock('../../env', () => ({ env: {} }));
let mailboxes = [{ id: 'bo-billing', email: 'billing@acme.test', always: false }];
vi.mock('../../lib/server-utils', () => ({ withDb: (run: (db: unknown) => unknown) => run('db') }));
vi.mock('../../lib/ai/context/shared', () => ({
  otherMailboxes: async () => mailboxes,
  sharedLayer: async () => '',
}));
const recallContext = vi.fn(
  async (scope: { connectionId: string }) => `MAIL ${scope.connectionId}`,
);
vi.mock('../../lib/memory/recall', () => ({ recallContext }));
const { otherMailboxTools, tools } = await import('./tools');
const { Tools } = await import('../../types');

const scope = { orgId: 'biz', connectionId: 'bo-box', userId: 'bo', ourAi: true as const };
const run = { toolCallId: 't', messages: [], context: {} };
const input = { mailbox: 'billing@acme.test', query: 'invoice' };
const name = Tools.SearchOtherMailbox;

describe('searching another of my mailboxes', () => {
  it('asks each time unless that mailbox may always be read', async () => {
    const status = async () => {
      const { toolApproval } = await otherMailboxTools(scope);
      return (toolApproval as Record<string, (i: unknown) => string>)[name]!(input);
    };
    expect(await status()).toBe('user-approval');
    mailboxes = [{ ...mailboxes[0]!, always: true }];
    expect(await status()).toBe('not-applicable');
  });

  it('reads only a mailbox the user still holds when the search runs', async () => {
    mailboxes = [{ id: 'bo-billing', email: 'billing@acme.test', always: true }];
    const search = (await otherMailboxTools(scope)).tools[name]!;
    expect(await search.execute!(input, run)).toBe('MAIL bo-billing');
    mailboxes = [];
    expect(await search.execute!(input, run)).toBe('That mailbox is no longer one of yours.');
    expect(recallContext).toHaveBeenCalledOnce();
  });

  it('is never offered where no one can be asked, nor to a user with one mailbox', async () => {
    mailboxes = [{ id: 'bo-billing', email: 'billing@acme.test', always: true }];
    expect(name in (await tools(scope))).toBe(false);
    mailboxes = [];
    expect((await otherMailboxTools(scope)).tools).toEqual({});
  });
});
