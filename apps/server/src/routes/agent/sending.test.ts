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
vi.mock('../../lib/sign-mail', () => ({
  signed: async (connectionId: string, mail: { message: string }) => ({
    ...mail,
    message: `${mail.message} signed by ${connectionId}`,
  }),
}));
const { ZeroDriver } = await import('.');

it('signs everything a mailbox sends, a draft or not, before its provider gets it', async () => {
  const driver = { create: vi.fn(), sendDraft: vi.fn() };
  const mailbox = Object.create(ZeroDriver.prototype, {
    name: { value: 'box' },
    driver: { value: driver },
    outboxStore: { value: { holdsDraft: () => false } },
    ctx: { value: { storage: { delete: async () => true } } },
    invalidateDrafts: { value: () => {} },
    invalidateSearches: { value: () => {} },
    afterImapMutation: { value: async () => {} },
  }) as InstanceType<typeof ZeroDriver>;
  const mail = { to: [], subject: '', message: 'Hello', attachments: [], headers: {} };
  await mailbox.create(mail);
  await mailbox.sendDraft('draft', mail);
  const signed = { ...mail, message: 'Hello signed by box' };
  expect(driver.create).toHaveBeenCalledWith(signed);
  expect(driver.sendDraft).toHaveBeenCalledWith('draft', signed);
});
