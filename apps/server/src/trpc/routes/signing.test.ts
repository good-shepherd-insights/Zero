import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SIGNATURES_UNAVAILABLE } from '../../lib/sign-mail';

const agent = {
  create: vi.fn(async (_mail: Record<string, unknown>) => {}),
  sendDraft: vi.fn(async (_id: string, _mail: Record<string, unknown>) => {}),
};
const updateUserSettings = vi.fn(async (_settings: Record<string, unknown>) => {});
vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/ai-access', () => ({ isAiEnabledForUser: async () => false }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: async () => ({ id: 'box', accessToken: 'a', refreshToken: 'r' }),
  getZeroAgent: async () => agent,
  getZeroDB: async () => ({
    findUserSettings: async () => ({ settings: {} }),
    updateUserSettings,
  }),
}));

const { mailRouter } = await import('./mail');
const { settingsRouter } = await import('./settings');
const ctx = {
  c: { header: () => {}, var: {}, executionCtx: { waitUntil: () => {} } },
  sessionUser: { id: 'bo' },
} as never;
const { send, unsubscribe } = mailRouter.createCaller(ctx);
const { save } = settingsRouter.createCaller(ctx);

beforeEach(() => vi.clearAllMocks());

describe('sending', () => {
  const mail = { to: [{ email: 'al@b.test' }], subject: 'Hi', message: 'Hello' };

  it('adds the person’s signature only for an app that does not add it itself', async () => {
    await send({ ...mail, serverSigns: true });
    await send({ ...mail, serverSigns: true, signatureId: 'short', draftId: 'd' });
    await send(mail);
    expect(agent.create.mock.calls.map(([sent]) => sent.signatureId)).toEqual([undefined, null]);
    expect(agent.sendDraft.mock.calls[0]![1].signatureId).toBe('short');
  });

  it('says why when the signatures could not be loaded', async () => {
    agent.create.mockRejectedValueOnce(new Error(SIGNATURES_UNAVAILABLE));
    await expect(send(mail)).rejects.toMatchObject({ reason: 'signaturesUnavailable' });
  });

  it('leaves an unsubscribe request unsigned, which no client can ask for itself', async () => {
    await unsubscribe({ emailAddress: 'leave+a=b@list.test', subject: ' ' });
    expect(agent.create).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'Unsubscribe Request', signatureId: false }),
    );
    await expect(send({ ...mail, signatureId: false as never })).rejects.toThrow();
  });
});

describe('saving signatures', () => {
  const signature = (id: string, html: string) => ({ id, name: 'Full', html });

  it('cleans them, then refuses what would not fit when read back', async () => {
    await save({ signatures: [signature('a', '<p>Bo</p><script>x</script>')] });
    expect(updateUserSettings.mock.calls[0]![0].signatures).toEqual([signature('a', '<p>Bo</p>')]);

    updateUserSettings.mockClear();
    const tooLarge = { reason: 'signaturesTooLarge' };
    // 60,000 characters, 300,000 once each & is written as &amp;
    await expect(save({ signatures: [signature('a', '&'.repeat(60_000))] })).rejects.toMatchObject(
      tooLarge,
    );
    const many = ['a', 'b', 'c'].map((id) => signature(id, 'x'.repeat(190_000)));
    await expect(save({ signatures: many })).rejects.toMatchObject(tooLarge);
    expect(updateUserSettings).not.toHaveBeenCalled();
  });
});
