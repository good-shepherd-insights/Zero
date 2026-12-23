import { expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  env: {},
  RpcTarget: class {},
  WorkerEntrypoint: class {},
  WorkflowEntrypoint: class {},
  DurableObject: class {},
}));
vi.mock('agents', () => ({ Agent: class {} }));
vi.mock('@cloudflare/ai-chat', () => ({ AIChatAgent: class {} }));
vi.mock('ai', async (actual) => ({
  ...(await actual<typeof import('ai')>()),
  generateText: async () => ({ text: 'from:ann boat' }),
}));
vi.mock('../../lib/ai-models', async (actual) => ({
  ...(await actual<typeof import('../../lib/ai-models')>()),
  modelFor: () => 'model',
}));
const getZeroAgent = vi.fn();
vi.mock('../../lib/server-utils', async (actual) => ({
  ...(await actual<typeof import('../../lib/server-utils')>()),
  getZeroAgent,
}));
const { ZeroDriver } = await import('.');
const { tools } = await import('./tools');
const { Tools } = await import('../../types');

const scope = { orgId: 'biz', connectionId: 'box', userId: 'bo', ourAi: true as const };
const run = { toolCallId: 't', messages: [], context: {} };

const open = (driver: object) => {
  const forgetAppLabel = vi.fn();
  const mailbox = Object.create(ZeroDriver.prototype, {
    name: { value: 'box' },
    env: { value: {} },
    providerId: { value: 'microsoft' },
    driver: { value: driver },
    labelStore: { value: { forgetAppLabel } },
    invalidateSearches: { value: () => {} },
  }) as InstanceType<typeof ZeroDriver>;
  return { mailbox, forgetAppLabel };
};

it("keeps a label's own settings when the mailbox refused to delete it", async () => {
  const refused = { refused: 'labelOnTooMany', params: { name: 'Bills', max: 1000 } };
  const deleteLabel = vi.fn(async (): Promise<object | void> => refused);
  const { mailbox, forgetAppLabel } = open({ deleteLabel });
  expect(await mailbox.deleteLabel('bills')).toEqual(refused);
  expect(forgetAppLabel).not.toHaveBeenCalled();
  deleteLabel.mockResolvedValueOnce(undefined);
  expect(await mailbox.deleteLabel('bills')).toBeUndefined();
  expect(forgetAppLabel).toHaveBeenCalledExactlyOnceWith('bills');
});

it('never tells the assistant that there is no mail when the search was cut short', async () => {
  const list = vi.fn(async () => ({ threads: [] as { id: string }[], incomplete: true }));
  getZeroAgent.mockResolvedValue(open({ list }).mailbox);
  const search = async () =>
    (await tools(scope, { serverRag: true }))[Tools.InboxRag]!.execute!(
      { query: 'boat' } as never,
      run,
    );
  await expect(search()).rejects.toThrow('such mail may exist');
  list.mockResolvedValueOnce({ threads: [{ id: 'a' }], incomplete: true });
  expect(await search()).toEqual(['a']);
  list.mockResolvedValueOnce({ threads: [], incomplete: false });
  expect(await search()).toEqual([]);
});

it('tells the assistant that a label was not deleted, and why', async () => {
  const refused = { refused: 'labelOnTooMany', params: { name: 'Bills', max: 1000 } };
  const { mailbox } = open({ deleteLabel: async () => refused });
  getZeroAgent.mockResolvedValue(mailbox);
  const remove = (await tools(scope, { serverRag: true }))[Tools.DeleteLabel]!;
  expect(await remove.execute!({ id: 'bills' } as never, run)).toEqual({
    id: 'bills',
    success: false,
    ...refused,
  });
});
