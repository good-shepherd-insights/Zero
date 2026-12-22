import {
  displayTimezone,
  formatDateTime,
  formatTimeAgo,
  fromDisplayTime,
  setDisplayTimezone,
} from './timezones';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDistanceToNowStrict } from 'date-fns';
import { formatDate } from './utils';

afterEach(() => {
  setDisplayTimezone();
  vi.useRealTimers();
});

describe('display timezone', () => {
  it('follows the browser for Device time and the setting otherwise', () => {
    expect(displayTimezone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    setDisplayTimezone('Asia/Tokyo');
    expect(displayTimezone()).toBe('Asia/Tokyo');
  });

  it('formats in the saved timezone', () => {
    setDisplayTimezone('Asia/Tokyo');
    const at = Date.UTC(2026, 0, 1, 23, 30);
    expect(formatDateTime(at, { day: 'numeric', hour: 'numeric', hourCycle: 'h23' })).toMatch(
      /\b2\b.*\b0?8\b/,
    );
  });

  it('decides "today" in the saved timezone', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 2, 1, 0) }); // 10:00 on Jan 2 in Tokyo
    setDisplayTimezone('Asia/Tokyo');
    expect(formatDate(new Date(Date.UTC(2026, 0, 1, 16, 0)).toISOString())).toBe('1:00 AM');
    setDisplayTimezone('America/New_York'); // 20:00 on Jan 1 there
    expect(formatDate(new Date(Date.UTC(2026, 0, 1, 16, 0)).toISOString())).toBe('11:00 AM');
  });

  it('keeps the English list formats it had', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 5, 20, 12, 0) });
    setDisplayTimezone('UTC');
    const list = (at: number) => formatDate(new Date(at).toISOString()).replace(/\s/g, ' ');
    expect(list(Date.UTC(2026, 5, 20, 9, 5))).toBe('9:05 AM');
    expect(list(Date.UTC(2026, 4, 3))).toBe('May 03');
    expect(list(Date.UTC(2025, 0, 5))).toBe('01/05/25');
  });

  it('says how long ago as date-fns did, in English', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 5, 20, 12, 0) });
    for (const seconds of [5, 90, 3 * 3600, 2 * 86_400, 45 * 86_400, 400 * 86_400]) {
      const at = Date.now() - seconds * 1000;
      expect(formatTimeAgo(at)).toBe(formatDistanceToNowStrict(at, { addSuffix: true }));
    }
  });

  it('reads typed times in the saved timezone, across a daylight-saving change', () => {
    setDisplayTimezone('America/New_York');
    expect(fromDisplayTime('2026-03-07T09:00').toISOString()).toBe('2026-03-07T14:00:00.000Z');
    expect(fromDisplayTime('2026-03-09T09:00').toISOString()).toBe('2026-03-09T13:00:00.000Z');
    setDisplayTimezone('Europe/Berlin');
    expect(fromDisplayTime('2026-10-26T09:00').toISOString()).toBe('2026-10-26T08:00:00.000Z');
  });

  it('reads a time a spring-forward skips, and one a fall-back repeats', () => {
    setDisplayTimezone('America/New_York');
    // 02:30 does not exist on 2026-03-08: it reads as 03:30 EDT.
    expect(fromDisplayTime('2026-03-08T02:30').toISOString()).toBe('2026-03-08T07:30:00.000Z');
    // 01:30 happens twice on 2026-11-01: the first, EDT, is taken.
    expect(fromDisplayTime('2026-11-01T01:30').toISOString()).toBe('2026-11-01T05:30:00.000Z');
  });

  it('counts calendar months across a year change', () => {
    vi.useFakeTimers({ now: Date.UTC(2026, 0, 5, 12) });
    setDisplayTimezone('UTC');
    expect(formatDate(new Date(Date.UTC(2025, 11, 20, 12)).toISOString())).toBe('Dec 20');
    expect(formatDate(new Date(Date.UTC(2025, 10, 20, 12)).toISOString())).toBe('11/20/25');
  });

  it('reads an unknown saved zone as device time instead of throwing', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    setDisplayTimezone('Mars/Olympus_Mons');
    expect(displayTimezone()).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect(() => formatDateTime(Date.now(), { hour: 'numeric' })).not.toThrow();
  });
});
