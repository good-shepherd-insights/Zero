import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MailSendError, NOT_SENT, type SendFate } from './driver/types';
import { asDraft, Outbox, type OutboxHost } from './outbox';
import { StandardizedError } from './driver/errors';
import type { CreateDraftData } from './schemas';
import type { IOutgoingMessage } from '../types';
import { outboxConfig } from './outbox-config';
import { DatabaseSync } from 'node:sqlite';

const mail: IOutgoingMessage = {
  to: [{ email: 'priya@example.com' }],
  cc: [{ email: 'carla@example.com' }],
  subject: 'Your visit',
  message: '<p>Hi</p>',
  attachments: [],
  headers: { 'In-Reply-To': '<a@b>' },
  threadId: 't1',
};
/** As a driver's error handler wraps it. */
const failure = (fate?: SendFate) =>
  new StandardizedError(new MailSendError('no', 'CODE', fate), 'create');
const overLimit = failure({ is: 'notSent', reason: 'dayLimit' });

const setup = () => {
  const db = new DatabaseSync(':memory:');
  const blobs = new Map<string, string>();
  const host = {
    storage: {
      exec: (query, ...args) => {
        const statement = db.prepare(query);
        return /^\s*(SELECT|PRAGMA)/i.test(query)
          ? (statement.all(...args) as Record<string, string | number | null>[])
          : (statement.run(...args), []);
      },
      transaction: (run) => run(),
    },
    mail: {
      put: async (id, email) => blobs.set(id, email),
      get: async (id) => blobs.get(id) ?? null,
      delete: async (id) => blobs.delete(id),
      list: vi.fn(async () => [] as { id: string; at: number }[]),
    },
    owner: vi.fn(async () => ({ userId: 'ann', undoSeconds: 5, connected: true })),
    open: vi.fn(async () => {}),
    send: vi.fn(async () => ({ threadId: 'sent-thread' })),
    hasDraft: vi.fn(async (): Promise<boolean | null> => true),
    keepClaim: vi.fn(async () => true),
    releaseClaim: vi.fn(async () => {}),
    draftMessage: vi.fn(async () => 'draft-message'),
    saveDraft: vi.fn(
      async (draft: CreateDraftData, _home?: string): Promise<string | null> =>
        draft.id ?? 'new-draft',
    ),
    usage: vi.fn(async () => null),
    sent: vi.fn(),
    wake: vi.fn(async () => {}),
  } satisfies OutboxHost;
  const hold = async (input: Partial<Parameters<Outbox['hold']>[0]> = {}) => {
    const held = await outbox.hold({ mail, ...input });
    if ('refused' in held) throw new Error(held.refused);
    return held.id;
  };
  const outbox = new Outbox(host);
  return { host, blobs, outbox, hold };
};
/** A draft of another mailbox, claimed there. */
const elsewhere = () => ({ mailboxId: 'home', draftId: 'd1', send: 'send-1' });
const pass = (seconds: number) => vi.advanceTimersByTime(seconds * 1000);

beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12) }));
afterEach(() => vi.useRealTimers());

describe('undo', () => {
  it('sends once the undo time is over, and only once', async () => {
    const { host, blobs, outbox, hold } = setup();
    const id = await hold({ draftId: 'd1' });
    expect(host.wake).toHaveBeenCalledWith(Date.now() + 5000);
    await outbox.run();
    expect(host.send).not.toHaveBeenCalled();
    pass(5);
    await Promise.all([outbox.run(), outbox.run()]);
    await outbox.run();
    expect(host.send).toHaveBeenCalledExactlyOnceWith(mail, 'd1');
    expect(await outbox.status(id)).toMatchObject({ state: 'sent', threadId: 'sent-thread' });
    expect(blobs.size).toBe(0);
  });

  it('never sends an undone email, and keeps its draft', async () => {
    const { host, outbox, hold } = setup();
    const id = await hold({ draftId: 'd1' });
    expect(await outbox.cancel(id)).toEqual({ stopped: true, draftId: 'd1' });
    pass(60);
    await outbox.run();
    expect(host.send).not.toHaveBeenCalled();
    // Written over: the held email is the newest text, whatever became of the draft.
    expect(host.saveDraft).toHaveBeenCalledExactlyOnceWith(asDraft(mail, 'd1'), undefined);
    expect(host.sent).not.toHaveBeenCalled();
  });

  it('gives the same answer when Undo is asked again, and another for an unknown email', async () => {
    const { host, blobs, outbox, hold } = setup();
    for (const at of [undefined, Date.now() + 86_400_000]) {
      const id = await hold({ at });
      const first = await outbox.cancel(id);
      expect(first).toEqual({ stopped: true, draftId: 'new-draft' });
      expect(await outbox.cancel(id)).toEqual(first);
      expect(await new Outbox(host).cancel(id)).toEqual(first);
      expect(await outbox.reschedule(id)).toBe('emailInDrafts');
    }
    expect(host.saveDraft).toHaveBeenCalledTimes(2);
    expect(await outbox.recent()).toEqual([]);
    expect(await outbox.scheduled()).toEqual([]);
    expect(blobs.size).toBe(0);
    expect(await outbox.cancel('unknown')).toBeNull();
    expect(await outbox.reschedule('unknown')).toBe('heldEmailNotFound');
  });

  it('can not be sent from another tab while its draft is being saved', async () => {
    const { host, blobs, outbox, hold } = setup();
    let saved = (_: string) => {};
    host.saveDraft.mockReturnValueOnce(new Promise((resolve) => (saved = resolve)));
    const id = await hold({ draftId: 'd1' });
    const canceling = outbox.cancel(id);
    await vi.waitFor(() => expect(host.saveDraft).toHaveBeenCalled());
    expect(await outbox.reschedule(id)).toBe('emailInDrafts');
    expect(await outbox.reschedule(id, Date.now() + 60_000)).toBe('emailInDrafts');
    expect(await outbox.cancel(id)).toEqual({ stopped: true, draftId: null });
    pass(60);
    await outbox.run();
    expect(blobs.size).toBe(1);
    saved('d1');
    expect(await canceling).toEqual({ stopped: true, draftId: 'd1' });
    expect(host.send).not.toHaveBeenCalled();
    expect(blobs.size).toBe(0);
  });

  it('stops the email even when it could not be saved as a draft, and keeps it here', async () => {
    const { host, outbox, hold } = setup();
    host.saveDraft.mockRejectedValueOnce(new Error('offline'));
    const id = await hold();
    expect(await outbox.cancel(id)).toEqual({ stopped: true, draftId: null });
    pass(60);
    await outbox.run();
    expect(host.send).not.toHaveBeenCalled();
    expect(await outbox.scheduled()).toMatchObject([{ id, state: 'failed', reason: 'canceled' }]);
    expect(await outbox.recent()).toMatchObject([{ id, state: 'failed', reason: 'canceled' }]);
    // The newest text is still here, to try again.
    expect(await outbox.cancel(id)).toEqual({ stopped: true, draftId: 'new-draft' });
  });

  it('says it is too late while the email is being sent, and after', async () => {
    const { host, outbox, hold } = setup();
    const id = await hold();
    let finish = (_: { threadId: string }) => {};
    host.send.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    pass(5);
    const running = outbox.run();
    await vi.waitFor(() => expect(host.send).toHaveBeenCalled());
    expect((await outbox.cancel(id))?.stopped).toBe(false);
    finish({ threadId: 'x' });
    await running;
    expect((await outbox.cancel(id))?.stopped).toBe(false);
  });

  it('says at once that a limit is reached, before holding anything', async () => {
    const { host, blobs, outbox } = setup();
    const usage = { sentToday: 9, dailyLimit: 10, sentThisMonth: 9, monthlyLimit: 100 };
    host.usage.mockResolvedValue(usage as never);
    expect(await outbox.hold({ mail })).toEqual({ refused: 'dayLimit' });
    // For another day, today's count says nothing.
    expect(await outbox.hold({ mail, at: Date.now() + 86_400_000 })).toHaveProperty('id');
    expect(blobs.size).toBe(1);
  });
});

describe('two ways to send the same email at once', () => {
  it('goes once when Send now is pressed as its time comes, also in two tabs', async () => {
    const { host, outbox, hold } = setup();
    const id = await hold({ at: Date.now() + 60_000, draftId: 'd1' });
    pass(60);
    await Promise.all([outbox.run(), outbox.reschedule(id), outbox.reschedule(id), outbox.run()]);
    expect(host.send).toHaveBeenCalledTimes(1);
    expect(await outbox.reschedule(id)).toBe('alreadySent');
    expect(await outbox.reschedule(id, Date.now() + 60_000)).toBe('alreadySent');
    pass(600);
    await outbox.run();
    expect(host.send).toHaveBeenCalledTimes(1);
  });

  it('goes once more when Send again is pressed in two tabs, and not while that send runs', async () => {
    const { host, outbox, hold } = setup();
    host.send.mockRejectedValueOnce(failure());
    const id = await hold();
    pass(5);
    await outbox.run();
    expect(await outbox.status(id)).toMatchObject({ state: 'unconfirmed' });
    let finish = (_: { threadId: string }) => {};
    host.send.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
    const tabs = [outbox.reschedule(id), outbox.reschedule(id)];
    await vi.waitFor(() => expect(host.send).toHaveBeenCalledTimes(2));
    expect(await outbox.reschedule(id)).toBe('alreadySent');
    expect(await outbox.cancel(id)).toEqual({ stopped: false, draftId: null });
    finish({ threadId: 'x' });
    await Promise.all(tabs);
    await outbox.run();
    expect(host.send).toHaveBeenCalledTimes(2);
  });
});

it('comes back whole when it is undone or canceled', async () => {
  const { host, outbox, hold } = setup();
  const file = { name: 'a.txt', type: 'text/plain', size: 1, lastModified: 0, base64: 'YQ==' };
  const whole = {
    ...mail,
    bcc: [{ email: 'sam@example.com' }],
    attachments: [file],
    fromEmail: 'Service <service@example.com>',
    signatureId: 'sig-1',
  };
  for (const at of [undefined, Date.now() + 86_400_000]) {
    await outbox.cancel(await hold({ mail: whole, draftId: 'd1', at }));
    expect(host.saveDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        id: 'd1',
        to: 'priya@example.com',
        cc: 'carla@example.com',
        bcc: 'sam@example.com',
        subject: 'Your visit',
        message: '<p>Hi</p>',
        attachments: [file],
        threadId: 't1',
        inReplyTo: '<a@b>',
        fromEmail: 'Service <service@example.com>',
        signatureId: 'sig-1',
      }),
      undefined,
    );
  }
});

describe('an email that was not sent', () => {
  it('is kept as a draft and says why', async () => {
    const { host, outbox, hold } = setup();
    host.send.mockRejectedValueOnce(overLimit);
    const id = await hold();
    pass(5);
    await outbox.run();
    expect(await outbox.recent()).toMatchObject([
      { id, state: 'failed', reason: 'dayLimit', draftId: 'new-draft' },
    ]);
    expect(await outbox.scheduled()).toEqual([]);
    expect(outbox.draftRefusal('d1')).toBeNull();
    // The draft is the email now, and may be edited: this copy is not sent any more.
    expect(await outbox.reschedule(id)).toBe('emailInDrafts');
    await outbox.cancel(id);
    expect(await outbox.recent()).toEqual([]);
  });

  it('waits in Scheduled for a new time when the person had picked one', async () => {
    const { host, outbox, hold } = setup();
    host.send.mockRejectedValueOnce(overLimit);
    const id = await hold({ at: Date.now() + 60_000, draftId: 'd1' });
    expect(outbox.draftRefusal('d1')).toEqual({ refused: 'emailWaiting' });
    pass(60);
    await outbox.run();
    pass(86_400);
    await outbox.run();
    expect(host.send).toHaveBeenCalledTimes(1);
    expect(await outbox.scheduled()).toMatchObject([{ id, state: 'failed', reason: 'dayLimit' }]);
    expect(await outbox.reschedule(id, Date.now() + 60_000)).toBeNull();
    pass(60);
    await outbox.run();
    expect(host.send).toHaveBeenCalledTimes(2);
    expect(outbox.draftRefusal('d1')).toEqual({ refused: 'draftGone' });
  });

  it('is tried again when its send could not start, then given up', async () => {
    const { host, outbox, hold } = setup();
    host.open.mockRejectedValue(new Error('database away'));
    const id = await hold();
    for (let i = 1; i < outboxConfig.retries; i++) {
      pass(outboxConfig.retrySeconds);
      await outbox.run();
      expect((await outbox.status(id))?.state).toBe('held');
    }
    pass(outboxConfig.retrySeconds);
    await outbox.run();
    // An outage, not a refusal.
    expect(await outbox.status(id)).toMatchObject({ state: 'failed', reason: 'unavailable' });
    expect(host.send).not.toHaveBeenCalled();
  });
});

describe('an email that may have been sent', () => {
  it('is never resent by itself after its send was cut off', async () => {
    const { host, outbox, hold } = setup();
    const id = await hold();
    host.send.mockReturnValueOnce(new Promise(() => {}));
    pass(5);
    void outbox.run();
    await vi.waitFor(() => expect(host.send).toHaveBeenCalled());
    const restarted = new Outbox(host);
    pass(600);
    await restarted.run();
    expect(host.send).toHaveBeenCalledTimes(1);
    expect(await restarted.scheduled()).toMatchObject([{ id, state: 'unconfirmed' }]);
    // Only the person sends it again.
    await restarted.reschedule(id);
    expect(host.send).toHaveBeenCalledTimes(2);
    expect(await restarted.scheduled()).toEqual([]);
  });

  it('says so when the answer was lost', async () => {
    const { host, outbox, hold } = setup();
    for (const error of [failure(), new Error('fetch failed')]) {
      host.send.mockRejectedValueOnce(error);
      await hold();
      pass(5);
      await outbox.run();
    }
    // Both lists: a mailbox may have no Scheduled folder.
    for (const list of [await outbox.scheduled(), await outbox.recent()])
      expect(list.map((email) => email.state)).toEqual(['unconfirmed', 'unconfirmed']);
  });

  it('goes again only to those who did not get it', async () => {
    const { host, outbox, hold } = setup();
    host.send.mockRejectedValueOnce(
      failure({ is: 'partly', reached: ['Priya@example.com'], rest: 'notSent' }),
    );
    const id = await hold();
    pass(5);
    await outbox.run();
    expect(await outbox.scheduled()).toMatchObject([{ state: 'unconfirmed', reason: 'partly' }]);
    // A second try that reaches nobody must not read as "not sent".
    host.send.mockRejectedValueOnce(failure(NOT_SENT));
    await outbox.reschedule(id);
    expect(await outbox.scheduled()).toMatchObject([{ state: 'unconfirmed', reason: 'partly' }]);
    await outbox.reschedule(id);
    expect(host.send).toHaveBeenLastCalledWith({ ...mail, skip: ['priya@example.com'] }, null);
    expect((await outbox.status(id))?.state).toBe('sent');
  });
});

it('says when the others may have it too, and keeps saying so', async () => {
  const { host, outbox, hold } = setup();
  host.send.mockRejectedValueOnce(
    failure({ is: 'partly', reached: ['priya@example.com'], rest: 'maybeSent' }),
  );
  const id = await hold();
  pass(5);
  await outbox.run();
  expect(await outbox.recent()).toMatchObject([{ state: 'unconfirmed', reason: 'partlyUnclear' }]);
  host.send.mockRejectedValueOnce(failure(NOT_SENT));
  await outbox.reschedule(id);
  expect(await outbox.recent()).toMatchObject([{ state: 'unconfirmed', reason: 'partlyUnclear' }]);
});

it('never reads as not sent once a try may have sent it', async () => {
  const { host, outbox, hold } = setup();
  host.send.mockRejectedValueOnce(failure()).mockRejectedValueOnce(overLimit);
  const id = await hold();
  pass(5);
  await outbox.run();
  await outbox.reschedule(id);
  expect(await outbox.status(id)).toMatchObject({ state: 'unconfirmed', reason: null });
});

it('tells the mailbox what went, once it went', async () => {
  const { host, outbox, hold } = setup();
  await hold();
  expect(host.sent).not.toHaveBeenCalled();
  pass(5);
  await outbox.run();
  expect(host.sent).toHaveBeenCalledExactlyOnceWith(mail);
});

it('does not send from a mailbox that was disconnected, and still lets the email be undone', async () => {
  const { host, outbox, hold } = setup();
  host.owner.mockResolvedValue({ userId: 'ann', undoSeconds: 5, connected: false });
  const undone = await hold();
  expect(await outbox.cancel(undone)).toMatchObject({ stopped: true });
  const id = await hold();
  pass(5);
  await outbox.run();
  expect(host.send).not.toHaveBeenCalled();
  expect(await outbox.recent()).toMatchObject([{ id, state: 'failed', reason: 'reconnect' }]);
});

it('waits as long as the provider asks, to the whole second, without having sent', async () => {
  const { host, outbox, hold } = setup();
  const at = Date.now() + 90_500;
  host.send.mockRejectedValueOnce(failure({ is: 'retryAt', at }));
  const id = await hold();
  pass(5);
  await outbox.run();
  expect(await outbox.status(id)).toMatchObject({
    state: 'held',
    dueAt: new Date(at + 500).toISOString(),
  });
  pass(90);
  await outbox.run();
  expect(host.send).toHaveBeenCalledTimes(2);
});

describe('a draft on its way out', () => {
  it('is held once, however often Send is pressed', async () => {
    const { blobs, outbox, hold } = setup();
    const both = await Promise.all([
      outbox.hold({ mail, draftId: 'd1' }),
      outbox.hold({ mail, draftId: 'd1' }),
    ]);
    expect(both.filter((held) => 'refused' in held)).toEqual([{ refused: 'emailWaiting' }]);
    expect(blobs.size).toBe(1);
    await hold({ draftId: 'd2' });
    for (const id of ['d1', 'd2'])
      expect(outbox.draftRefusal(id)).toEqual({ refused: 'emailWaiting' });
    expect(outbox.draftMessagesHeld()).toEqual(new Set(['draft-message']));
  });

  it('is held once for one press of Send, and answered the same when asked again', async () => {
    const { host, blobs, outbox } = setup();
    const press = { mail, sendId: 'press-1' };
    const [first, second] = await Promise.all([outbox.hold(press), outbox.hold(press)]);
    expect(first).toHaveProperty('id');
    expect(second).toEqual(first);
    expect(blobs.size).toBe(1);
    pass(5);
    await outbox.run();
    // The same email, as it is now.
    expect(await outbox.hold(press)).toEqual({ ...first, state: 'sent' });
    pass(60);
    await outbox.run();
    expect(host.send).toHaveBeenCalledTimes(1);
  });

  it('says the email was undone when an undone press of Send is asked again', async () => {
    const { outbox, hold } = setup();
    const id = await hold({ sendId: 'press-1' });
    await outbox.cancel(id);
    expect(await outbox.hold({ mail, sendId: 'press-1' })).toMatchObject({ id, state: 'failed' });
  });

  it("goes out once from another mailbox's draft, also when asked again after it went", async () => {
    const { host, outbox, hold } = setup();
    const source = elsewhere();
    const undone = await hold({ source });
    expect(await outbox.hold({ mail, source })).toEqual({ refused: 'emailWaiting' });
    await outbox.cancel(undone);
    await hold({ source });
    await hold({ draftId: 'd1' });
    pass(5);
    await outbox.run();
    expect(host.send).toHaveBeenCalledTimes(2);
    expect(await outbox.hold({ mail, source })).toEqual({ refused: 'alreadySent' });
    expect(await outbox.hold({ mail, draftId: 'd1' })).toEqual({ refused: 'alreadySent' });
  });

  it('is sent when it was never seen in Drafts: that is no proof it was deleted', async () => {
    const { host, outbox, hold } = setup();
    host.hasDraft.mockResolvedValue(null);
    await hold({ draftId: 'd1' });
    pass(5);
    await outbox.run();
    expect(host.send).toHaveBeenCalledExactlyOnceWith(mail, 'd1');
  });

  it('is not held when the mailbox knows it is gone', async () => {
    const { host, blobs, outbox, hold } = setup();
    host.hasDraft.mockResolvedValueOnce(false);
    expect(await outbox.hold({ mail, draftId: 'd1' })).toEqual({ refused: 'draftGone' });
    expect(blobs.size).toBe(0);
    // Seen while it was held, and no longer: gone, even from a copy that can be behind.
    await hold({ draftId: 'd1' });
    host.hasDraft.mockResolvedValue(null);
    pass(5);
    await outbox.run();
    expect(host.send).not.toHaveBeenCalled();
  });

  it('is claimed by one send from another mailbox, until that lets go or never says it went', async () => {
    const { host, outbox, hold } = setup();
    const both = await Promise.all([outbox.claimDraft('d1', 'a'), outbox.claimDraft('d1', 'b')]);
    expect(both).toEqual([null, { refused: 'emailWaiting' }]);
    expect(await outbox.hold({ mail, draftId: 'd1' })).toEqual({ refused: 'emailWaiting' });
    expect(await outbox.sendDraft('d1', vi.fn())).toEqual({ refused: 'emailWaiting' });
    // The same press of Send, asked again: also once the draft was deleted.
    host.hasDraft.mockResolvedValueOnce(false);
    expect(await outbox.claimDraft('d1', 'a')).toBeNull();

    // It ran out and another send took the draft: the first can neither keep nor free it.
    pass(outboxConfig.claimMinutes * 60);
    expect(outbox.draftRefusal('d1')).toBeNull();
    expect(await outbox.claimDraft('d1', 'b')).toBeNull();
    expect(outbox.keepClaim('d1', 'a')).toBe(false);
    outbox.releaseDraft('d1', 'a');
    expect(outbox.keepClaim('d1', 'b')).toBe(true);

    pass(400 * 86_400);
    expect(await new Outbox(host).claimDraft('d1', 'c')).toEqual({ refused: 'draftGone' });
    // Asked again after it went, the claim stays kept.
    expect(await outbox.claimDraft('d1', 'b')).toBeNull();
    expect(outbox.draftRefusal('d1')).toEqual({ refused: 'draftGone' });
    outbox.releaseDraft('d1', 'b');
    host.hasDraft.mockResolvedValueOnce(false);
    expect(await outbox.claimDraft('d1', 'c')).toEqual({ refused: 'draftGone' });
    await hold({ draftId: 'd1' });
    expect(await outbox.claimDraft('d1', 'c')).toEqual({ refused: 'emailWaiting' });
  });

  it('is taken for an email whose claim is gone, unless its own mailbox has or had it', async () => {
    const { host, outbox, hold } = setup();
    // Its mailbox was removed, or the claim ran out: nobody has it.
    expect(outbox.keepClaim('d1', 'a')).toBe(true);
    await outbox.claimDraft('d2', 'a');
    pass(outboxConfig.claimMinutes * 60);
    expect(outbox.keepClaim('d2', 'a')).toBe(true);
    for (const id of ['d1', 'd2'])
      expect(outbox.draftRefusal(id)).toEqual({ refused: 'draftGone' });

    // It ran out, and the draft waits, is being sent, or was sent here.
    for (const id of ['held', 'going', 'sent']) await outbox.claimDraft(id, 'a');
    pass(outboxConfig.claimMinutes * 60);
    await hold({ draftId: 'held', at: Date.now() + 3_600_000 });
    expect(outbox.keepClaim('held', 'a')).toBe(false);
    await outbox.sendDraft('going', async () => expect(outbox.keepClaim('going', 'a')).toBe(false));
    await outbox.sendDraft('sent', async () => {});
    expect(outbox.keepClaim('sent', 'a')).toBe(false);
    expect(host.send).not.toHaveBeenCalled();
  });

  it('stays an ordinary draft when it was changed after its claim ran out, while the email goes', async () => {
    const { outbox, hold } = setup();
    await outbox.claimDraft('d1', 'a');
    // Refused while the claim runs, so nothing to remember.
    outbox.draftChanged('d1');
    expect(outbox.draftRefusal('d1')).toEqual({ refused: 'emailWaiting' });

    pass(outboxConfig.claimMinutes * 60);
    outbox.draftChanged('d1');
    expect(outbox.keepClaim('d1', 'a')).toBe(true);
    expect(outbox.draftRefusal('d1')).toBeNull();
    expect(outbox.changedSince('d1')).toBe(true);

    // Sent after that, here: the first email must not go as well.
    await hold({ draftId: 'd1' });
    expect(outbox.changedSince('d1')).toBe(false);
    expect(outbox.keepClaim('d1', 'a')).toBe(false);
  });

  it('is used once it was sent from its own mailbox, at once or after its undo time', async () => {
    const { host, outbox, hold } = setup();
    // A copy of a server's mail can still show it.
    host.hasDraft.mockResolvedValue(null);
    await outbox.sendDraft('d1', async () => 'sent');
    await hold({ draftId: 'd2' });
    pass(5);
    await outbox.run();
    for (const id of ['d1', 'd2']) {
      expect(await outbox.sendDraft(id, vi.fn())).toEqual({ refused: 'draftGone' });
      expect(await outbox.claimDraft(id, 'a')).toEqual({ refused: 'draftGone' });
    }
    // One that failed can be sent again.
    await expect(
      outbox.sendDraft('d3', () => Promise.reject(new Error('offline'))),
    ).rejects.toThrow('offline');
    expect(await outbox.sendDraft('d3', async () => 'sent')).toBe('sent');
  });

  it('is freed in its own mailbox once its email is a draft here instead', async () => {
    const { host, outbox, hold } = setup();
    const source = elsewhere();
    await outbox.cancel(await hold({ source }));
    expect(host.releaseClaim).toHaveBeenLastCalledWith(source);
    host.send.mockRejectedValueOnce(overLimit);
    await hold({ source });
    pass(5);
    await outbox.run();
    expect(host.releaseClaim).toHaveBeenCalledTimes(2);
    await hold({ source });
    host.owner.mockResolvedValue({ userId: 'next', undoSeconds: 5, connected: true });
    await outbox.recent();
    expect(host.releaseClaim).toHaveBeenCalledTimes(3);
    // A draft of this mailbox was never claimed, whatever its id looks like.
    await outbox.cancel(await hold({ draftId: 'other:stranger:d2' }));
    expect(host.releaseClaim).toHaveBeenCalledTimes(3);
  });

  it('is not sent from here once another send took it: the person decides', async () => {
    const { host, outbox, hold } = setup();
    const source = elsewhere();
    host.keepClaim.mockResolvedValueOnce(false);
    const id = await hold({ source });
    pass(5);
    await outbox.run();
    expect(host.keepClaim).toHaveBeenCalledExactlyOnceWith(source);
    expect(host.send).not.toHaveBeenCalled();
    expect(await outbox.status(id)).toMatchObject({ state: 'failed', reason: 'draftGone' });
    await outbox.reschedule(id);
    expect(host.send).toHaveBeenCalledOnce();
  });

  it('can be sent again once it failed and is back in Drafts', async () => {
    const { host, outbox, hold } = setup();
    host.send.mockRejectedValueOnce(overLimit);
    await hold({ draftId: 'd1' });
    pass(5);
    await outbox.run();
    await hold({ draftId: 'd1' });
    pass(5);
    await outbox.run();
    expect(host.send).toHaveBeenCalledTimes(2);
    expect(await outbox.recent()).toEqual([]);
  });

  it('is not sent when it is gone: the person decides', async () => {
    const { host, outbox, hold } = setup();
    host.hasDraft.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const early = await hold({ draftId: 'd1' });
    pass(5);
    await outbox.run();
    expect(host.send).not.toHaveBeenCalled();
    host.send.mockRejectedValueOnce(failure({ is: 'notSent', reason: 'draftGone' }));
    const late = await hold({ draftId: 'd2' });
    pass(5);
    await outbox.run();
    expect(await outbox.scheduled()).toMatchObject([
      { id: early, state: 'failed', reason: 'draftGone' },
      { id: late, state: 'failed', reason: 'draftGone' },
    ]);
    expect(await outbox.recent()).toMatchObject([
      { id: early, subject: mail.subject, reason: 'draftGone' },
      { id: late, reason: 'draftGone' },
    ]);
    expect(host.saveDraft).not.toHaveBeenCalled();
    await outbox.reschedule(early);
    expect(host.send).toHaveBeenLastCalledWith(mail, null);
  });
});

it('says when a stored email is gone, until the person dismisses it', async () => {
  const { host, blobs, outbox, hold } = setup();
  const id = await hold({ draftId: 'd1' });
  blobs.clear();
  pass(5);
  await outbox.run();
  expect(host.send).not.toHaveBeenCalled();
  expect(await outbox.scheduled()).toMatchObject([{ id, reason: 'mailMissing' }]);
  expect(await outbox.cancel(id)).toEqual({ stopped: true, draftId: 'd1' });
  expect(await outbox.scheduled()).toEqual([]);
});

it('forgets an undone email after a day too, with nothing else to wake it', async () => {
  const { host, outbox, hold } = setup();
  await outbox.cancel(await hold());
  expect(host.wake).toHaveBeenLastCalledWith(
    Date.now() + outboxConfig.keepSettledHours * 3_600_000,
  );
});

it('forgets settled emails after a day, and stored ones no row knows', async () => {
  const { host, blobs, outbox, hold } = setup();
  const day = outboxConfig.keepSettledHours * 3600;
  const id = await hold();
  pass(5);
  await outbox.run();
  expect(host.wake).toHaveBeenLastCalledWith(Date.now() + day * 1000);
  const waiting = await hold({ at: Date.now() + 2 * day * 1000 });
  blobs.set('orphan', '{}').set('new', '{}');
  pass(day);
  host.mail.list.mockResolvedValue([
    { id: 'orphan', at: 0 },
    { id: waiting, at: 0 },
    { id: 'new', at: Date.now() },
  ]);
  await outbox.run();
  expect(await outbox.status(id)).toBeNull();
  expect([...blobs.keys()].sort()).toEqual([waiting, 'new'].sort());
});

it('goes back to the mailbox it was written in, and nowhere else', async () => {
  const { host, outbox, hold } = setup();
  const id = await hold({ source: elsewhere() });
  const undone = { stopped: true, draftId: 'new-draft', draftMailbox: 'home' };
  expect(await outbox.cancel(id, 'home')).toEqual(undone);
  expect(await outbox.cancel(id, 'home')).toEqual(undone);
  expect(host.saveDraft).toHaveBeenCalledExactlyOnceWith(asDraft(mail), 'home');
  // Its draft is here already: a second one there could be sent too.
  const own = await hold({ draftId: 'd1' });
  expect(await outbox.cancel(own, 'home')).toEqual({ stopped: true, draftId: 'd1' });
  expect(host.saveDraft).toHaveBeenLastCalledWith(asDraft(mail, 'd1'), undefined);
  // Neither lost nor doubled when it can't be saved there.
  host.saveDraft.mockRejectedValueOnce(new Error('offline'));
  const kept = await hold({ source: elsewhere() });
  expect(await outbox.cancel(kept, 'home')).toEqual({ stopped: true, draftId: null });
  expect(await outbox.scheduled()).toMatchObject([{ id: kept, state: 'failed' }]);
  expect(host.saveDraft).toHaveBeenCalledTimes(3);
});

it('adds what it needs to the outbox of a mailbox that already had one', async () => {
  const { host, hold, outbox } = setup();
  for (const column of ['source_mailbox', 'source_send', 'draft_mailbox'])
    host.storage.exec(`ALTER TABLE mail_outbox DROP COLUMN ${column}`);
  const updated = new Outbox(host);
  const held = await updated.hold({ mail, source: elsewhere() });
  if ('refused' in held) throw new Error(held.refused);
  await updated.cancel(held.id);
  expect(host.releaseClaim).toHaveBeenCalledWith(elsewhere());
  expect(await outbox.status(await hold())).toMatchObject({ state: 'held' });
});

describe('a mailbox that changes hands', () => {
  it('sends nothing its last owner left waiting; it becomes a draft', async () => {
    const { host, blobs, outbox, hold } = setup();
    await hold({ at: Date.now() + 60_000 });
    host.owner.mockResolvedValue({ userId: 'admin', undoSeconds: 5, connected: true });
    pass(60);
    await outbox.run();
    expect(host.send).not.toHaveBeenCalled();
    expect(host.saveDraft).toHaveBeenCalledExactlyOnceWith(asDraft(mail), undefined);
    expect(await outbox.scheduled()).toEqual([]);
    expect(blobs.size).toBe(0);
  });

  it('sends nothing when the handover lands just before the send', async () => {
    const { host, outbox, hold } = setup();
    await hold();
    host.open.mockImplementationOnce(async () => {
      host.owner.mockResolvedValue({ userId: 'admin', undoSeconds: 5, connected: true });
    });
    pass(5);
    await outbox.run();
    expect(host.send).not.toHaveBeenCalled();
  });

  it('neither sends nor deletes what it holds while no owner is found', async () => {
    const { host, blobs, outbox, hold } = setup();
    const id = await hold();
    host.owner.mockResolvedValueOnce(null as never);
    pass(5);
    await outbox.run();
    expect(host.send).not.toHaveBeenCalled();
    expect(blobs.size).toBe(1);
    expect((await outbox.status(id))?.state).toBe('held');
  });
});

it('holds only so many emails for later', async () => {
  const { blobs, outbox, hold } = setup();
  const at = Date.now() + 60_000;
  for (let i = 0; i < outboxConfig.maxScheduled; i++) await hold({ at });
  expect(await outbox.hold({ mail, at })).toEqual({ refused: 'full' });
  expect(blobs.size).toBe(outboxConfig.maxScheduled);
  // Nor by giving an undo a later time; sending it now is fine.
  const undo = await hold();
  expect(await outbox.reschedule(undo, at)).toBe('full');
  expect(await outbox.scheduled()).toHaveLength(outboxConfig.maxScheduled);
  expect(await outbox.reschedule(undo)).toBeNull();
});

it('holds only so many undos, and so much mail', async () => {
  const { outbox, hold } = setup();
  for (let i = 0; i < outboxConfig.maxUndo; i++) await hold();
  expect(await outbox.hold({ mail })).toEqual({ refused: 'tooMany' });
  const message = 'x'.repeat((outboxConfig.maxHeldMB / 2) * 1024 * 1024);
  const at = Date.now() + 60_000;
  await hold({ at, mail: { ...mail, message } });
  expect(await outbox.hold({ at, mail: { ...mail, message } })).toEqual({ refused: 'tooLarge' });
});

it('leaves out of a draft what the composer adds back, and who already has the email', () => {
  const file = { name: 'a', type: 'b', size: 1, lastModified: 0, base64: '' };
  const draft = asDraft({
    ...mail,
    originalMessage: '<blockquote>Quoted</blockquote>',
    attachments: [file, { ...file, forwarded: true }],
    skip: ['carla@example.com'],
  });
  expect(draft).toMatchObject({ message: mail.message, attachments: [file], cc: '' });
});

it('keeps recipients and threading in the draft it makes', () => {
  expect(asDraft(mail)).toMatchObject({
    to: 'priya@example.com',
    cc: 'carla@example.com',
    threadId: 't1',
    inReplyTo: '<a@b>',
  });
});
