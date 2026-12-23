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

it('tells the assistant who has an email that reached only some, and which draft is for the others', async () => {
  const answer = vi.fn();
  getZeroAgent.mockResolvedValue({ create: answer });
  const send = async (partly: string, draftId: string | null) => {
    answer.mockResolvedValueOnce({ partly, reached: ['bo@x.test'], draftId });
    return (await tools(scope, { serverRag: true }))[Tools.SendEmail]!.execute!(
      { to: [{ email: 'Bo@x.test' }, { email: 'cy@x.test' }], subject: 'Hi', message: 'x' },
      run,
    );
  };
  const reached = 'Only some people got it. Never send it again to bo@x.test.';
  const draft = ' Draft d2 holds it for the others.';
  const ask = ' Some of the others may have it too: ask the person before you send it to them.';
  for (const [partly, draftId, text] of [
    ['partly', 'd2', reached + draft],
    ['partlyUnclear', 'd2', reached + draft + ask],
    ['partlyUnclear', null, reached + ask],
  ] as const)
    await expect(send(partly, draftId)).rejects.toThrow(new Error(text));
  answer.mockResolvedValueOnce({ waiting: { dueAt: '2026-12-24T14:00:00.000Z' } });
  const held = await (
    await tools(scope, { serverRag: true })
  )[Tools.SendEmail]!.execute!({ to: [{ email: 'bo@x.test' }], subject: 'Hi', message: 'x' }, run);
  expect(held).toEqual({
    waitingUntil: '2026-12-24T14:00:00.000Z',
    note: expect.stringContaining('never that it was sent'),
  });
});
