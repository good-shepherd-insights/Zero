import { beforeEach, describe, expect, it, vi } from 'vitest';

const mailbox = () => ({
  outbox: vi.fn(
    async (method: string, ..._args: unknown[]): Promise<unknown> =>
      method === 'hold' ? { id: 'held-1', dueAt: 'soon' } : method === 'cancel' ? null : false,
  ),
  outreach: vi.fn(async () => {}),
  deleteDraft: vi.fn(async (): Promise<unknown> => undefined),
  createDraft: vi.fn(async (): Promise<unknown> => undefined),
  create: vi.fn(async () => {}),
  sendDraft: vi.fn(async (): Promise<unknown> => undefined),
});
const refuse = (answer: unknown) => vi.fn(async () => answer);
let boxes = { active: mailbox(), other: mailbox() };
const learnWritingStyle = vi.fn();
let providerId = 'google';
const row = (id: string) => ({
  id,
  providerId,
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
  getZeroAgent: async (id: 'active' | 'other') => boxes[id],
  getZeroDB: async () => ({ findUserConnection: async (id: string) => row(id) }),
  withDb: vi.fn(),
}));
const { checkHolds, sendingRouter } = await import('./sending');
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
  boxes = { active: mailbox(), other: mailbox() };
});

describe('what a mailbox can hold before sending', () => {
  it('refuses undo where held mail has not been tried yet', () => {
    expect(() => checkHolds('microsoft', 'undo')).toThrow('mailboxLacksFeature');
    for (const id of ['google', 'imap', 'cloudflare', 'aiinbx'])
      expect(() => checkHolds(id, 'undo')).not.toThrow();
  });

  it('refuses mail for later until the mailbox shows its Scheduled folder', () => {
    for (const id of ['google', 'imap', 'cloudflare', 'microsoft', 'gone'])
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

describe('sending a draft from another mailbox', () => {
  const sendId = '5f0c1f0e-6a4b-4d53-9d0c-0d6a1c2b3e4f';

  it('names the draft it came from, then deletes it', async () => {
    expect(await send({ connectionId: 'other', sendId })).toEqual({
      success: true,
      held: { id: 'held-1', dueAt: 'soon' },
    });
    expect(boxes.other.outbox).toHaveBeenCalledWith(
      'hold',
      expect.objectContaining({ draftId: undefined, source: 'active:d1', sendId }),
    );
    expect(boxes.active.deleteDraft).toHaveBeenCalledWith('d1');
    // Learned from once it went, not while it can be undone.
    expect(learnWritingStyle).not.toHaveBeenCalled();
  });

  it('is refused while its own mailbox is sending the draft', async () => {
    boxes.active.outbox.mockResolvedValueOnce(true);
    await expect(send({ connectionId: 'other' })).rejects.toMatchObject({ reason: 'emailWaiting' });
    expect(boxes.other.outbox).not.toHaveBeenCalled();
  });

  it('still offers Undo when the draft could not be deleted', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {});
    boxes.active.deleteDraft.mockRejectedValueOnce(new Error('offline'));
    expect((await send({ connectionId: 'other' })).held).toEqual({ id: 'held-1', dueAt: 'soon' });
    log.mockRestore();
  });

  it('is taken back when its own mailbox began sending the draft meanwhile', async () => {
    boxes.active.deleteDraft.mockResolvedValueOnce({ refused: 'emailWaiting' });
    await expect(send({ connectionId: 'other' })).rejects.toMatchObject({ reason: 'emailWaiting' });
    expect(boxes.other.outbox).toHaveBeenLastCalledWith('cancel', 'held-1');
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
