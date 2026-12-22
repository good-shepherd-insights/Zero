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
  signed: async (connectionId: string, mail: { message: string; signatureId?: string | null }) => ({
    ...mail,
    message: `${mail.message} signed by ${connectionId} with ${mail.signatureId}`,
  }),
}));
const { ZeroDriver } = await import('.');

it('signs everything a mailbox sends, a draft or not, before its provider gets it', async () => {
  const driver = { create: vi.fn(), sendDraft: vi.fn() };
  const mailbox = Object.create(ZeroDriver.prototype, {
    name: { value: 'box' },
    driver: { value: driver },
    outboxStore: { value: { sendDraft: (_: string, send: () => unknown) => send() } },
    ctx: { value: { storage: { get: async () => null, delete: async () => true } } },
    invalidateDrafts: { value: () => {} },
    invalidateSearches: { value: () => {} },
    afterImapMutation: { value: async () => {} },
  }) as InstanceType<typeof ZeroDriver>;
  const mail = { to: [], subject: '', message: 'Hello', attachments: [], headers: {} };
  await mailbox.create(mail);
  await mailbox.sendDraft('draft', mail);
  await mailbox.sendDraft('draft', { ...mail, signatureId: 'short' });
  const messages = [
    ...driver.create.mock.calls,
    ...driver.sendDraft.mock.calls.map(([, m]) => [m]),
  ];
  expect(messages.map(([sent]) => sent.message)).toEqual([
    'Hello signed by box with undefined',
    // The draft was saved with "No signature", and the sender names none.
    'Hello signed by box with null',
    'Hello signed by box with short',
  ]);
});
