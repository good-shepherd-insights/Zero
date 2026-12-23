import { beforeEach, describe, expect, it, vi } from 'vitest';

const agent = {
  create: vi.fn(async (_mail: Record<string, unknown>): Promise<unknown> => undefined),
  sendDraft: vi.fn(
    async (_id: string, _mail: Record<string, unknown>): Promise<unknown> => undefined,
  ),
};
const saveUserSettings = vi.fn(async (_db: unknown, _userId: string, changes: object) => changes);
vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/ai-access', () => ({ isAiEnabledForUser: async () => false }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: async () => ({
    id: 'box',
    providerId: 'google',
    mailType: null,
    accessToken: 'a',
    refreshToken: 'r',
  }),
  getZeroAgent: async () => agent,
  withFreshDb: async (run: (db: null) => unknown) => run(null),
}));
vi.mock('../../lib/user-settings', () => ({ saveUserSettings }));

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

  it('says why an email reached nobody, whichever way it was sent', async () => {
    agent.create.mockResolvedValue({ notSent: 'dayLimit' });
    await expect(send(mail)).rejects.toMatchObject({ reason: 'dayLimit' });
    await expect(unsubscribe({ emailAddress: 'a@b.test', subject: '' })).rejects.toMatchObject({
      reason: 'dayLimit',
    });
    agent.create.mockReset();
    agent.sendDraft.mockResolvedValueOnce({ notSent: 'providerRefused', detail: 'No such user' });
    await expect(send({ ...mail, draftId: 'd' })).rejects.toMatchObject({
      reason: 'providerRefused',
      detail: 'No such user',
    });
  });

  it('leaves an unsubscribe request unsigned, which no client can ask for itself', async () => {
    const fromEmail = 'extra@us.test';
    await unsubscribe({ emailAddress: 'leave+a=b@list.test', subject: ' ', fromEmail });
    expect(agent.create).toHaveBeenCalledWith(
      expect.objectContaining({ subject: 'Unsubscribe Request', writtenByApp: true, fromEmail }),
    );
    for (const emailAddress of ['a@b.test, c@d.test', 'Al <a@b.test>', 'a@b.test\nBcc: c@d.test'])
      await expect(unsubscribe({ emailAddress, subject: '' })).rejects.toThrow();
    expect(agent.create).toHaveBeenCalledTimes(1);
    await send({ ...mail, writtenByApp: true } as typeof mail);
    expect(agent.create.mock.lastCall![0]).not.toHaveProperty('writtenByApp');
  });
});

describe('saving signatures', () => {
  const signature = (id: string, html: string) => ({ id, name: 'Full', html });

  it('cleans them, then refuses what would not fit when read back', async () => {
    await save({ signatures: [signature('a', '<p>Bo</p><script>x</script>')] });
    const signatures = [signature('a', '<p>Bo</p>')];
    expect(saveUserSettings).toHaveBeenCalledWith(null, 'bo', { signatures });

    saveUserSettings.mockClear();
    const tooLarge = { reason: 'signaturesTooLarge' };
    // 60,000 characters, 300,000 once each & is written as &amp;; the other is refused uncleaned.
    for (const html of ['&'.repeat(60_000), `<script>${'x'.repeat(400_000)}</script>`])
      await expect(save({ signatures: [signature('a', html)] })).rejects.toMatchObject(tooLarge);
    const many = ['a', 'b', 'c'].map((id) => signature(id, 'x'.repeat(190_000)));
    await expect(save({ signatures: many })).rejects.toMatchObject(tooLarge);
    expect(saveUserSettings).not.toHaveBeenCalled();
  });
});
