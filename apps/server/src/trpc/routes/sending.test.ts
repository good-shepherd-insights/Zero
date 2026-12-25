import { beforeEach, describe, expect, it, vi } from 'vitest';

const mailbox = () => ({
  outbox: vi.fn(
    async (method: string, ..._args: unknown[]): Promise<unknown> =>
      method === 'hold'
        ? { id: 'held-1', dueAt: 'soon', state: 'held' }
        : ['claimDraft', 'asked', 'cancel'].includes(method)
          ? null
          : false,
  ),
  outreach: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ done: undefined })),
  deleteDraft: vi.fn(async (): Promise<unknown> => undefined),
  createDraft: vi.fn(async (): Promise<unknown> => undefined),
  getDraft: vi.fn(async (): Promise<unknown> => undefined),
  create: vi.fn(async (): Promise<unknown> => undefined),
  sendDraft: vi.fn(async (): Promise<unknown> => undefined),
});
const refuse = (answer: unknown) => vi.fn(async () => answer);
const getZeroAgent = vi.fn(async (id: 'active' | 'other', _options?: object) => boxes[id]);
let boxes = { active: mailbox(), other: mailbox() };
const learnWritingStyle = vi.fn();
let providerId = 'google';
const row = (id: string) => ({
  id,
  providerId,
  mailType: null,
  email: `${id}@x.test`,
  accessToken: 'a',
  refreshToken: 'r',
});

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/server-timing', () => ({
  withServerTiming: (_c: unknown, _name: string, run: () => unknown) => run(),
}));
vi.mock('../../services/writing-style-service', () => ({ learnWritingStyle }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: async () => row('active'),
  getZeroAgent,
  getZeroDB: async () => ({ findUserConnection: async (id: string) => row(id) }),
  withDb: vi.fn(),
  withFreshDb: (run: (db: unknown) => unknown) =>
    run({ query: { member: { findFirst: async () => ({ role: 'member' }) } } }),
}));
/** What the business gave as its postal address. */
let postalAddress: string | null;
vi.mock('../../lib/outreach/business', () => ({
  sendingBusiness: async () => ({ id: 'acme', postalAddress }),
}));
const { checkHolds, checkSendTime, sendingRouter } = await import('./sending');
const { mailRouter } = await import('./mail');
const { draftsRouter } = await import('./drafts');
const ctx = {
  sessionUser: { id: 'ann' },
  c: { res: new Response(), executionCtx: { waitUntil: vi.fn() }, var: {} },
} as never;
const send = (input: object) =>
  mailRouter.createCaller(ctx).send({
    to: [{ email: 'bo@x.test' }],
    subject: 'Hi',
    message: '<p>x</p>',
    draftId: 'd1',
    undo: true,
    ...input,
  });

beforeEach(() => {
  vi.clearAllMocks();
  providerId = 'google';
  postalAddress = '100 Example Street';
  boxes = { active: mailbox(), other: mailbox() };
});

describe('marketing email of a business without a postal address', () => {
  it('is refused as Send is pressed, from any mailbox, before anything is held or claimed', async () => {
    providerId = 'aiinbx';
    postalAddress = null;
    for (const input of [{}, { connectionId: 'other' }, { undo: false }])
      await expect(send(input)).rejects.toMatchObject({ reason: 'noPostalAddress' });
    for (const box of Object.values(boxes))
      for (const call of [box.outbox, box.create, box.sendDraft])
        expect(call).not.toHaveBeenCalled();
    postalAddress = '100 Example Street';
    expect((await send({})).held).toMatchObject({ id: 'held-1' });
  });

  it('does not stop business email', async () => {
    providerId = 'cloudflare';
    postalAddress = null;
    expect((await send({})).held).toMatchObject({ id: 'held-1' });
  });
});

describe('marketing email larger than its provider sends', () => {
  const file = (bytes: number) => ({
    name: 'a.pdf',
    type: 'application/pdf',
    size: bytes,
    lastModified: 0,
    base64: Buffer.alloc(bytes).toString('base64'),
  });

  it('is refused as Send is pressed, before anything is held or claimed', async () => {
    providerId = 'aiinbx';
    for (const input of [{}, { connectionId: 'other' }, { undo: false }])
      await expect(send({ ...input, attachments: [file(3_000_000)] })).rejects.toMatchObject({
        reason: 'emailTooLarge',
      });
    for (const box of Object.values(boxes))
      for (const call of [box.outbox, box.create, box.sendDraft])
        expect(call).not.toHaveBeenCalled();
    expect((await send({ attachments: [file(2_900_000)] })).held).toMatchObject({ id: 'held-1' });
  });

  it('does not stop business email', async () => {
    providerId = 'cloudflare';
    expect((await send({ attachments: [file(3_000_000)] })).held).toMatchObject({ id: 'held-1' });
  });
});

describe('what a mailbox can hold before sending', () => {
  it('refuses a time already past, or too far ahead, and says which', () => {
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    expect(() => checkSendTime('cloudflare', at(-0.001))).toThrow('scheduleInPast');
    expect(() => checkSendTime('cloudflare', at(1000))).toThrow('scheduleOutOfRange');
    expect(() => checkSendTime('cloudflare', at(1))).not.toThrow();
  });

  it('refuses undo where held mail has not been tried yet', () => {
    expect(() => checkHolds('microsoft', 'undo')).toThrow('mailboxLacksFeature');
    for (const id of ['google', 'imap', 'cloudflare', 'aiinbx'])
      expect(() => checkHolds(id, 'undo')).not.toThrow();
  });

  it('keeps mail for later only where the mailbox does that itself', () => {
    for (const id of ['google', 'imap', 'cloudflare'])
      expect(() => checkHolds(id, 'later')).not.toThrow();
    for (const id of ['microsoft', 'aiinbx', 'gone'])
      expect(() => checkHolds(id, 'later')).toThrow('mailboxLacksFeature');
  });

  it('refuses to make an undo a later send where the provider keeps those', async () => {
    providerId = 'aiinbx';
    const at = new Date(Date.now() + 3_600_000).toISOString();
    boxes.active.outbox.mockResolvedValueOnce(true);
    await expect(
      sendingRouter.createCaller(ctx).reschedule({ id: 'held-1', at }),
    ).rejects.toMatchObject({ reason: 'mailboxLacksFeature' });
    expect(boxes.active.outbox).toHaveBeenCalledExactlyOnceWith('has', 'held-1');
    await sendingRouter.createCaller(ctx).reschedule({ id: 'eml_1', at });
    expect(boxes.active.outreach).toHaveBeenCalledWith('reschedule', 'eml_1', at);
  });

  it("shows the reason a provider refused for, and keeps the provider's words for the log", async () => {
    providerId = 'aiinbx';
    const message = 'AI Inbx POST /pacing-rules failed (402): no rules left';
    boxes.active.outreach.mockResolvedValueOnce({ refused: 'pacingRulesFull', message });
    await expect(sendingRouter.createCaller(ctx).rules()).rejects.toMatchObject({
      reason: 'pacingRulesFull',
      detail: undefined,
      cause: { message },
    });
    boxes.active.outreach.mockResolvedValueOnce({ done: [] });
    expect(await sendingRouter.createCaller(ctx).rules()).toEqual([]);
  });

  it('switches hours only where the mailbox has them', async () => {
    const off = () => sendingRouter.createCaller(ctx).switchHours({ id: 'pace_h', enabled: false });
    providerId = 'microsoft';
    await expect(off()).rejects.toMatchObject({ reason: 'mailboxLacksFeature' });
    expect(boxes.active.outreach).not.toHaveBeenCalled();
    providerId = 'aiinbx';
    boxes.active.outreach.mockResolvedValueOnce({ done: undefined });
    await off();
    expect(boxes.active.outreach).toHaveBeenCalledWith('switchHours', 'pace_h', false, false);
  });

  it('refuses sending hours that end when or before they start, or in no time zone', async () => {
    providerId = 'aiinbx';
    const hours = (startMinute: number, endMinute: number, timezone = 'UTC') =>
      sendingRouter.createCaller(ctx).saveRule({
        kind: 'hours',
        timezone,
        windows: [{ days: [0], startMinute, endMinute }],
        jitterMinutes: 0,
      });
    for (const end of [540, 539])
      await expect(hours(540, end)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(hours(540, 600, 'Mars/Base')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(boxes.active.outreach).not.toHaveBeenCalled();
  });
});

it('refuses to open a draft that is gone, and says so', async () => {
  boxes.active = { ...mailbox(), getDraft: refuse({ refused: 'draftGone' }) };
  await expect(draftsRouter.createCaller(ctx).get({ id: 'd1' })).rejects.toMatchObject({
    reason: 'draftGone',
    code: 'CONFLICT',
  });
});

it('says a draft is on its way out when it is sent, saved or deleted again', async () => {
  const held = { refused: 'emailWaiting' };
  boxes.active = {
    ...mailbox(),
    sendDraft: refuse(held),
    createDraft: refuse(held),
    deleteDraft: refuse(held),
  };
  const drafts = draftsRouter.createCaller(ctx);
  for (const asked of [
    () => send({ undo: false }),
    () =>
      drafts.create({
        id: 'd1',
        to: '',
        subject: '',
        message: '',
        threadId: null,
        fromEmail: null,
      }),
    () => drafts.delete({ id: 'd1' }),
  ])
    await expect(asked()).rejects.toMatchObject({ reason: 'emailWaiting' });
  expect(learnWritingStyle).not.toHaveBeenCalled();
});

it('says an email is unknown, not that it already left', async () => {
  const caller = sendingRouter.createCaller(ctx);
  await expect(caller.cancel({ id: 'x' })).rejects.toMatchObject({ reason: 'heldEmailNotFound' });
  boxes.active.outbox.mockResolvedValueOnce('heldEmailNotFound');
  await expect(caller.sendScheduled({ id: 'x' })).rejects.toMatchObject({
    reason: 'heldEmailNotFound',
  });
});

it('reaches mail waiting in any mailbox of the person, also a disconnected one', async () => {
  const caller = sendingRouter.createCaller(ctx);
  const at = { id: 'held-1', connectionId: 'other' };
  boxes.other.outbox.mockResolvedValue({ stopped: true, draftId: null });
  expect(await caller.cancel(at)).toMatchObject({ draftMailbox: 'other' });
  // The open mailbox gets the draft.
  expect(boxes.other.outbox).toHaveBeenLastCalledWith('cancel', 'held-1', 'active');
  await caller.recent({ connectionId: 'other' });
  await caller.outcome(at);
  boxes.other.outbox.mockResolvedValue(null);
  await caller.sendScheduled(at);
  await caller.recent();
  expect(boxes.active.outbox.mock.calls).toEqual([['recent']]);
  // Signing in would fail for one waiting to be reconnected.
  for (const [, options] of getZeroAgent.mock.calls)
    expect(options).toEqual({ initializeAuth: false });
});

it('says who has an email the provider was to send later, when it took only some of them', async () => {
  providerId = 'aiinbx';
  const params = { reached: ['bo@x.test'], draftId: 'd1' };
  boxes.active.sendDraft.mockResolvedValueOnce({ partly: 'partly', ...params });
  const scheduledAt = new Date(Date.now() + 3_600_000).toISOString();
  await expect(send({ scheduledAt })).rejects.toMatchObject({ reason: 'partly', params });
  expect(boxes.active.outbox).not.toHaveBeenCalled();
  expect(learnWritingStyle).not.toHaveBeenCalled();
});

describe('sending a draft from another mailbox', () => {
  const sendId = '5f0c1f0e-6a4b-4d53-9d0c-0d6a1c2b3e4f';

  it('names the draft it came from, then deletes it', async () => {
    expect(await send({ connectionId: 'other', sendId })).toEqual({
      success: true,
      held: { id: 'held-1', dueAt: 'soon', state: 'held' },
    });
    const source = { mailboxId: 'active', draftId: 'd1', send: sendId };
    expect(boxes.other.outbox).toHaveBeenCalledWith(
      'hold',
      expect.objectContaining({ draftId: undefined, source, sendId }),
    );
    expect(boxes.active.outbox.mock.calls).toEqual([['claimDraft', 'd1', sendId]]);
    expect(boxes.active.deleteDraft).toHaveBeenCalledWith('d1', sendId);
    // Learned from once it went, not while it can be undone.
    expect(learnWritingStyle).not.toHaveBeenCalled();
  });

  it('is refused while its own mailbox is sending the draft', async () => {
    for (const reason of ['emailWaiting', 'draftGone']) {
      boxes.active.outbox.mockResolvedValueOnce({ refused: reason });
      await expect(send({ connectionId: 'other', undo: false })).rejects.toMatchObject({ reason });
    }
    expect(boxes.other.create).not.toHaveBeenCalled();
    expect(boxes.active.outbox).toHaveBeenCalledTimes(2);
  });

  it('still offers Undo when the draft could not be deleted', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    boxes.active.deleteDraft.mockRejectedValueOnce(new Error('offline'));
    expect((await send({ connectionId: 'other' })).held).toMatchObject({ id: 'held-1' });
    log.mockRestore();
  });

  it('lets go of the draft when the email was refused, also when that fails', async () => {
    boxes.other.outbox.mockResolvedValueOnce(null).mockResolvedValueOnce({ refused: 'tooLarge' });
    boxes.active.outbox.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('offline'));
    await expect(send({ connectionId: 'other', sendId })).rejects.toMatchObject({
      reason: 'outboxTooLarge',
    });
    expect(boxes.active.outbox).toHaveBeenLastCalledWith('releaseDraft', 'd1', sendId);
    expect(boxes.active.deleteDraft).not.toHaveBeenCalled();
  });

  it('says it waits, not that it went, when its hours or a limit hold it', async () => {
    const waiting = { id: 'held-2', dueAt: 'later', state: 'held', waiting: true };
    for (const connectionId of ['other', undefined]) {
      const box = connectionId ? boxes.other.create : boxes.active.sendDraft;
      box.mockResolvedValueOnce({ waiting });
      expect((await send({ connectionId, undo: false })).held).toEqual(waiting);
    }
    // Only what was sent from another mailbox leaves its draft behind there.
    expect(boxes.active.deleteDraft).toHaveBeenCalledOnce();
    expect(learnWritingStyle).not.toHaveBeenCalled();
  });

  it('lets go of the draft when the email reached nobody, and says why', async () => {
    boxes.other.create.mockResolvedValueOnce({ notSent: 'dayLimit' });
    await expect(send({ connectionId: 'other', undo: false })).rejects.toMatchObject({
      reason: 'dayLimit',
    });
    const [[, , token], released] = boxes.active.outbox.mock.calls;
    expect(released).toEqual(['releaseDraft', 'd1', token]);
    expect(boxes.active.deleteDraft).not.toHaveBeenCalled();
  });

  it('swaps the draft for the one that holds what is left, once some people have the email', async () => {
    const reached = ['bo@x.test'];
    boxes.other.create.mockResolvedValueOnce({ partly: 'partly', reached, draftId: 'd2' });
    await expect(send({ connectionId: 'other', undo: false })).rejects.toMatchObject({
      reason: 'partly',
      params: { reached, draftId: 'd2' },
    });
    expect(boxes.other.create).toHaveBeenCalledWith(expect.anything(), 'active');
    const [[, , token]] = boxes.active.outbox.mock.calls;
    expect(boxes.active.deleteDraft).toHaveBeenCalledExactlyOnceWith('d1', token);
    expect(boxes.active.outbox).toHaveBeenCalledOnce();
    // Nothing holds what is left: the draft stays, and is free again.
    boxes.other.create.mockResolvedValueOnce({ partly: 'partlyUnclear', reached, draftId: null });
    await expect(send({ connectionId: 'other', undo: false })).rejects.toMatchObject({
      reason: 'partlyUnclear',
    });
    expect(boxes.active.outbox).toHaveBeenLastCalledWith('releaseDraft', 'd1', expect.anything());
    expect(boxes.active.deleteDraft).toHaveBeenCalledOnce();
  });

  it('keeps the draft claimed when the answer was lost: the email may have gone', async () => {
    boxes.other.create.mockRejectedValueOnce(new Error('offline'));
    await expect(send({ connectionId: 'other', undo: false })).rejects.toThrow('offline');
    expect(boxes.active.outbox).toHaveBeenCalledExactlyOnceWith(
      'claimDraft',
      'd1',
      expect.any(String),
    );
  });

  it('answers a retry with the email of the first try, without the draft', async () => {
    for (const state of ['failed', 'held']) {
      const first = { id: 'held-1', dueAt: 'soon', state };
      boxes.other.outbox.mockResolvedValueOnce(first);
      expect((await send({ connectionId: 'other', sendId })).held).toEqual(first);
    }
    expect(boxes.other.outbox.mock.calls).toEqual([
      ['asked', sendId],
      ['asked', sendId],
    ]);
    expect(boxes.active.outbox).not.toHaveBeenCalled();
    // Undone, the draft is an ordinary one again; still waiting, the first try may not have got to it.
    expect(boxes.active.deleteDraft).toHaveBeenCalledExactlyOnceWith('d1', sendId);
  });

  it('learns at once from mail that went at once', async () => {
    await send({ undo: false });
    expect(boxes.active.sendDraft).toHaveBeenCalledWith('d1', expect.anything());
    expect(learnWritingStyle).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'active' }),
      '<p>x</p>',
    );
  });
});
