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
});
