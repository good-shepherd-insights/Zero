import { describe, expect, it } from 'vitest';
import { nextOpening } from './hours';

const weekdays = [{ days: [0, 1, 2, 3, 4], startMinute: 540, endMinute: 1020 }];
const tz = 'America/New_York';

describe('nextOpening', () => {
  it('is null inside the hours', () => {
    // Tuesday 2026-12-15 10:00 in New York.
    expect(nextOpening(tz, weekdays, new Date('2026-12-15T15:00:00Z'))).toBeNull();
  });

  it('is the next morning after closing', () => {
    // Tuesday 18:00 New York -> Wednesday 09:00 New York.
    expect(nextOpening(tz, weekdays, new Date('2026-12-15T23:00:00Z'))?.toISOString()).toBe(
      '2026-12-16T14:00:00.000Z',
    );
  });

  it('skips the weekend', () => {
    // Friday 2026-12-18 18:00 New York -> Monday 09:00.
    expect(nextOpening(tz, weekdays, new Date('2026-12-18T23:00:00Z'))?.toISOString()).toBe(
      '2026-12-21T14:00:00.000Z',
    );
  });

  it('opens later today before the hours start', () => {
    // Tuesday 07:00 New York -> 09:00 the same day.
    expect(nextOpening(tz, weekdays, new Date('2026-12-15T12:00:00Z'))?.toISOString()).toBe(
      '2026-12-15T14:00:00.000Z',
    );
  });

  it('keeps to the wall clock across a change of the clocks', () => {
    const nights = [{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: 150, endMinute: 300 }];
    const opens = (now: string) => nextOpening(tz, nights, new Date(now))?.toISOString();
    // 2:30 does not exist on 2026-03-08: the clock goes from 2:00 to 3:00.
    expect(opens('2026-03-08T06:59:00Z')).toBe('2026-03-08T07:30:00.000Z');
    expect(opens('2026-03-08T12:00:00Z')).toBe('2026-03-09T06:30:00.000Z');
    // 1:30 comes twice on 2026-11-01; between the two, the second is next.
    const twice = [{ days: [6], startMinute: 90, endMinute: 110 }];
    expect(nextOpening(tz, twice, new Date('2026-11-01T06:10:00Z'))?.toISOString()).toBe(
      '2026-11-01T06:30:00.000Z',
    );
  });

  it('moves the hours of a day, never past its midnight', () => {
    const opens = (now: string, drift: number) =>
      nextOpening(tz, weekdays, new Date(now), () => drift)?.toISOString() ?? null;
    expect(opens('2026-12-15T13:50:00Z', -10)).toBeNull();
    expect(opens('2026-12-15T21:50:00Z', -10)).toBe('2026-12-16T13:50:00.000Z');
    expect(opens('2026-12-15T13:50:00Z', 10)).toBe('2026-12-15T14:10:00.000Z');
    const always = [{ days: [0, 1, 2, 3, 4, 5, 6], startMinute: 0, endMinute: 1440 }];
    expect(nextOpening(tz, always, new Date('2026-12-15T04:59:00Z'), () => 30)).toBeNull();
  });
});
