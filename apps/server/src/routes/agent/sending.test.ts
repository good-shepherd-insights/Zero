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
const marketingTerms = vi.hoisted(() =>
  vi.fn(
    async (_: string, people: string[]) =>
      new Map(people.map((address) => [address, { footer: ` for ${address}`, headers: {} }])),
  ),
);
vi.mock('../../lib/outreach/terms', () => ({ marketingTerms }));
const { ZeroDriver } = await import('.');

const mail = { to: [], subject: '', message: 'Hello', attachments: [], headers: {} };
/** A mailbox of `providerId` that hands its mail to `driver`. */
const mailboxOf = (driver: object, providerId = 'google', mailType: string | null = null) =>
  Object.create(ZeroDriver.prototype, {
    name: { value: 'box' },
    driver: { value: driver },
    providerId: { value: providerId },
    mailType: { value: mailType },
    outboxStore: {
      value: {
        sendDraft: (_: string, send: () => unknown) => send(),
        waitFor: async (error: unknown) => {
          throw error;
        },
      },
    },
    ctx: { value: { storage: { get: async () => null, delete: async () => true } } },
    invalidateDrafts: { value: () => {} },
    invalidateSearches: { value: () => {} },
    afterImapMutation: { value: async () => {} },
  }) as InstanceType<typeof ZeroDriver>;

it('signs everything a mailbox sends, a draft or not, before its provider gets it', async () => {
  const driver = { create: vi.fn(), sendDraft: vi.fn() };
  const mailbox = mailboxOf(driver);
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

it('sends one email to all its people, and one each only where a link is personal', async () => {
  const people = {
    to: [{ email: 'a@x.test' }, { email: 'b@x.test' }],
    cc: [{ email: 'c@x.test' }],
    bcc: [{ email: 'd@x.test' }],
  };
  const sent = async (providerId: string, more: object = {}) => {
    const driver = { create: vi.fn(async (_: object) => ({ id: 'm' })) };
    await mailboxOf(driver, providerId).create({ ...mail, ...people, ...more });
    return driver.create.mock.calls.map(([email]) => email);
  };
  for (const providerId of ['google', 'microsoft', 'imap', 'cloudflare'])
    expect(await sent(providerId)).toEqual([
      { ...mail, ...people, message: 'Hello signed by box with undefined', signatureId: undefined },
    ]);
  expect(await sent('aiinbx')).toMatchObject([
    { to: [people.to[0]], message: 'Hello signed by box with undefined for a@x.test' },
    { to: [people.to[1]] },
    { to: people.cc },
    { to: people.bcc },
  ]);
  expect(marketingTerms).toHaveBeenCalledExactlyOnceWith(
    'box',
    ['a', 'b', 'c', 'd'].map((name) => `${name}@x.test`),
  );
  // An invite, for example.
  expect(await sent('aiinbx', { writtenByApp: true })).toMatchObject([people]);
});

it('says nothing went when the kind of mail is not in the list', async () => {
  const driver = { create: vi.fn() };
  // One that may have gone would throw.
  expect(await mailboxOf(driver, 'aiinbx', 'gone').create(mail)).toEqual({ notSent: 'unexpected' });
  expect(driver.create).not.toHaveBeenCalled();
});
