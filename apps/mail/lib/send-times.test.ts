import { sameLimitDay, sendTime, suggestedTimes } from './send-times';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { setDisplayTimezone } from './timezones';

beforeEach(() => {
  vi.useFakeTimers();
  setDisplayTimezone('America/New_York');
});
afterEach(() => {
  setDisplayTimezone('');
  vi.useRealTimers();
});
const at = (now: string) => suggestedTimes(new Date(now)).map((each) => each.at.toISOString());

it("suggests the person's own mornings, also late in their evening", () => {
  // Thursday 11 PM in New York, already Friday in UTC.
  expect(at('2026-12-18T04:00:00Z')).toEqual([
    '2026-12-18T13:00:00.000Z',
    '2026-12-18T18:00:00.000Z',
    '2026-12-21T13:00:00.000Z',
  ]);
  // Sunday: Monday is tomorrow. Monday: the next one.
  expect(at('2026-12-20T17:00:00Z')).toHaveLength(2);
  expect(at('2026-12-21T17:00:00Z')[2]).toBe('2026-12-28T13:00:00.000Z');
  // The clocks go back that night: still 8 AM there.
  expect(at('2026-10-31T17:00:00Z')[0]).toBe('2026-11-01T13:00:00.000Z');
  // And forward.
  expect(at('2027-03-13T17:00:00Z')[0]).toBe('2027-03-14T12:00:00.000Z');
});

it('names today and tomorrow, and gives other days their date', () => {
  vi.setSystemTime('2026-12-18T04:00:00Z');
  expect(sendTime('2026-12-18T04:30:00Z')).toMatch(/^today, 11:30/);
  expect(sendTime('2026-12-18T13:00:00Z')).toMatch(/^tomorrow, 8:00/);
  expect(sendTime('2026-12-21T13:00:00Z')).toMatch(/^Mon, Dec 21, 8:00/);
});

it('says the daily limit is used only on the day it was, for the person and for the count', () => {
  const due = '2026-12-18T17:00:00.000Z';
  vi.setSystemTime('2026-12-18T20:00:00Z');
  expect(sameLimitDay(due)).toBe(true);
  // 8 PM in New York: the count starts again.
  vi.setSystemTime('2026-12-19T01:00:00Z');
  expect(sameLimitDay(due)).toBe(false);
  // Due at 11 PM the day before in New York, the same UTC day.
  vi.setSystemTime('2026-12-18T20:00:00Z');
  expect(sameLimitDay('2026-12-18T04:00:00.000Z')).toBe(false);
});
