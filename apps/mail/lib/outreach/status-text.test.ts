import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sendingNotes, sentNowText } from './status-text';

const at = (hour: number, day = 22) => new Date(Date.UTC(2026, 11, day, hour)).toISOString();
beforeEach(() => vi.useFakeTimers({ now: Date.parse(at(12)), toFake: ['Date'] }));
afterEach(() => vi.useRealTimers());

const sent = { id: 'a', is: 'sent' } as const;
const waiting = (time: string | null) => ({ id: 'b', is: 'waiting', at: time }) as const;
const notSent = (reason: 'dayLimit' | 'partly' | 'heldEmailNotFound' | null) =>
  ({ id: 'c', is: 'notSent', reason }) as const;

it('gives one notice for a press of Send now, the worst news first', () => {
  expect(sentNowText([sent, sent])).toEqual({ is: 'success', text: 'Sent' });
  expect(sentNowText([waiting(at(18))]).text).toMatch(/^Goes out /);
  const later = sentNowText([sent, waiting(at(20)), waiting(at(18))]);
  expect(later.text).toBe(sentNowText([sent, waiting(at(18))]).text);
  expect(later.text).toMatch(/^The next one goes out about /);
  expect(sentNowText([waiting(null)])).toEqual({ is: 'message', text: 'Waiting to send' });
  expect(sentNowText([sent, waiting(at(18)), notSent('dayLimit')])).toEqual({
    is: 'error',
    text: 'Not sent: your business reached its daily limit.',
  });
});

it('never says "Not sent" of an email that some people have, or may have', () => {
  expect(sentNowText([notSent('partly')]).text).toMatch(/^Some people didn't get this/);
  for (const reason of [null, 'heldEmailNotFound'] as const)
    expect(sentNowText([notSent(reason)]).text).not.toMatch(/Not sent/);
});

const usage = (changes: object) => ({
  active: true,
  plan: { id: 'free', price: { amount: 0, currency: 'USD' } },
  sentToday: 40,
  dailyLimit: 100,
  sentThisMonth: 400,
  monthlyLimit: 1000,
  ...changes,
});
/** Open all week from 14:00 to 16:00 UTC: closed now, and at midnight. */
const hours = {
  id: 'h',
  kind: 'hours' as const,
  reach: 'mailbox' as const,
  enabled: true,
  timezone: 'UTC',
  windows: [{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: 840, endMinute: 960 }],
  jitterMinutes: 0,
};
const full = { sentToday: 100, resumesAt: at(0, 23) };

it('says when mail goes and what is left to send', () => {
  expect(sendingNotes(usage({}), undefined, true)).toEqual(['60 sends left today']);
  const [closed, left] = sendingNotes(usage({}), hours, true);
  expect(closed).toMatch(/^Outside your sending hours\. Send puts it in Waiting to send/);
  expect(left).toBe('60 sends left today');
  expect(sendingNotes(usage({}), { ...hours, enabled: false }, true)).toEqual([left]);
  expect(sendingNotes(undefined, undefined, true)).toEqual([]);
  // The provider refuses it then.
  expect(sendingNotes(usage({ sentToday: 100 }), undefined, true)).toEqual(['No sends left today']);
});

it('gives one time at the limit of the day: the later of the limit and the hours', () => {
  const limit = sendingNotes(usage(full), undefined, true);
  const both = sendingNotes(usage(full), hours, true);
  for (const notes of [limit, both]) {
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatch(
      /^Today’s limit is reached\. Send puts it in Waiting to send for about /,
    );
  }
  // The hours' next opening is today, but the limit holds until tomorrow.
  const later = sendingNotes(usage({ sentToday: 100, resumesAt: at(14, 23) }), undefined, true);
  expect(both).toEqual(later);
  expect(both).not.toEqual(limit);
});

it('says nothing of a limit whose day is over while the composer was open', () => {
  vi.setSystemTime(Date.parse(at(1, 23)));
  expect(sendingNotes(usage(full), undefined, true)).toEqual([]);
  expect(sendingNotes(usage(full), hours, true)).toEqual([
    expect.stringMatching(/^Outside your sending hours/),
  ]);
});

it('says only that the month is used up, hours or not', () => {
  for (const each of [undefined, hours])
    expect(sendingNotes(usage({ sentToday: 100, sentThisMonth: 1000 }), each, true)).toEqual([
      'No sends left this month',
    ]);
});

it('says nothing of times where nothing can go, but does where that is not known', () => {
  const paused = { active: false, paused: { problems: 3, days: 7 } };
  expect(sendingNotes(usage(paused), hours, true)).toEqual([]);
  expect(sendingNotes(usage({ active: false, pending: true }), hours, true)).toEqual([]);
  expect(sendingNotes(usage({ ...paused, resumesAt: at(0, 23) }), undefined, true)).toEqual([]);
  expect(sendingNotes(undefined, hours, true)).toEqual([
    expect.stringMatching(/^Outside your sending hours/),
  ]);
});
