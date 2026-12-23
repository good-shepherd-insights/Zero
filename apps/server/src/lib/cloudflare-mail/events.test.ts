import { handleSendingEvent, problemCode, sendingEventSchema, type SendingEvent } from './events';
import { findMailboxByAddress, recordDeliveryProblem } from './mailboxes';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../env', () => ({ env: {} }));
vi.mock('./mailboxes', () => ({
  findMailboxByAddress: vi.fn(async () => ({ connectionId: 'c1' })),
  recordDeliveryProblem: vi.fn(async () => false),
}));

const event = (type: string, bounce?: string) => ({
  type: `cf.email.sending.message.${type}`,
  payload: { sender: 'me@biz.test', bounce: bounce ? { type: bounce } : undefined },
});

describe('problemCode', () => {
  it('counts complaints and hard bounces only', () => {
    expect(problemCode(event('complained'))).toBe('E_COMPLAINT');
    expect(problemCode(event('bounced', 'hard'))).toBe('E_HARD_BOUNCE');
    expect(problemCode(event('bounced', 'soft'))).toBeNull();
    expect(problemCode(event('delivered'))).toBeNull();
    // Only Email Sending's own event types count.
    expect(problemCode({ type: 'message.complained', payload: {} })).toBeNull();
  });
});

describe('sendingEventSchema', () => {
  it('reads an event and refuses a message that is not one', () => {
    const bounce = {
      type: 'cf.email.sending.message.bounced',
      payload: { sender: 'a@b.test', bounce: { type: 'hard' } },
    };
    expect(sendingEventSchema.safeParse(bounce).success).toBe(true);
    // What is only shown may be missing or odd: the event still counts.
    const odd = {
      ...bounce,
      payload: { ...bounce.payload, subject: null, recipient: 7 },
      metadata: 0,
    };
    expect(sendingEventSchema.parse(odd).payload.bounce).toEqual({ type: 'hard' });
    expect(sendingEventSchema.safeParse({ type: 'x' }).success).toBe(false);
    expect(sendingEventSchema.safeParse('not json').success).toBe(false);
  });
});

describe('handleSendingEvent', () => {
  const db = {} as never;
  const deliver = vi.fn(async (_connectionId: string, _raw: Uint8Array) => {});
  const onSuspended = vi.fn();
  const handle = (
    type: string,
    bounce?: string,
    sender = 'Me <me@biz.test>',
    more: Partial<SendingEvent['payload']> = {},
  ) =>
    handleSendingEvent(
      db,
      {
        type: `cf.email.sending.message.${type}`,
        payload: {
          sender,
          eventId: 'ev1',
          recipient: 'gone@else.test',
          ...(bounce && { bounce: { type: bounce } }),
          ...more,
        },
      },
      { deliver, onSuspended },
    );
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it("counts a hard bounce with the event's id and tells the sender's mailbox", async () => {
    await handle('bounced', 'hard');
    expect(findMailboxByAddress).toHaveBeenCalledWith(db, 'me@biz.test');
    expect(recordDeliveryProblem).toHaveBeenCalledWith(db, 'c1', 'E_HARD_BOUNCE', 'ev1');
    expect(deliver).toHaveBeenCalledExactlyOnceWith('c1', expect.any(Uint8Array));
  });

  it('tells of a soft bounce that ran out of tries, without counting it', async () => {
    await handle('bounced', 'soft');
    expect(recordDeliveryProblem).not.toHaveBeenCalled();
    expect(deliver).toHaveBeenCalledOnce();
  });

  it('counts a complaint without a notice: that email arrived', async () => {
    await handle('complained');
    expect(recordDeliveryProblem).toHaveBeenCalledOnce();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('does nothing about mail still being tried, or from no mailbox here', async () => {
    await handle('deferred', 'soft');
    vi.mocked(findMailboxByAddress).mockResolvedValueOnce(undefined);
    await handle('bounced', 'hard', 'noreply@login.test');
    expect(recordDeliveryProblem).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('tells the mailbox when a problem suspends it, and only then', async () => {
    await handle('complained');
    expect(onSuspended).not.toHaveBeenCalled();
    vi.mocked(recordDeliveryProblem).mockResolvedValueOnce(true);
    await handle('complained');
    expect(onSuspended).toHaveBeenCalledExactlyOnceWith('c1');
  });

  it('knows an event without an id by its email and recipient, for the count and the notice', async () => {
    const noId = { eventId: undefined, messageId: 'm1@biz.test' };
    await handle('bounced', 'hard', undefined, noId);
    await handle('bounced', 'hard', undefined, noId);
    await handle('bounced', 'hard', undefined, { ...noId, recipient: 'other@else.test' });
    const counted = vi.mocked(recordDeliveryProblem).mock.calls.map((call) => call[3]);
    expect(counted[1]).toBe(counted[0]);
    expect(counted[0]).not.toContain('@');
    expect(counted[2]).not.toBe(counted[0]);
    const [first, again, other] = deliver.mock.calls.map(
      ([, raw]) => /^Message-ID: (.*)$/m.exec(new TextDecoder().decode(raw))?.[1],
    );
    expect(again).toBe(first);
    expect(other).not.toBe(first);
  });

  it('logs an event with nothing to know it by, and counts nothing', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await handle('bounced', 'hard', undefined, { eventId: undefined });
    expect(warn).toHaveBeenCalledOnce();
    expect(recordDeliveryProblem).not.toHaveBeenCalled();
    expect(deliver).not.toHaveBeenCalled();
  });

  it('fails when the notice is not filed, so the queue tries again', async () => {
    deliver.mockRejectedValueOnce(new Error('storage down'));
    await expect(handle('bounced', 'hard')).rejects.toThrow('storage down');
  });
});
