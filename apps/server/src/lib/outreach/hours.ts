import type { SendingWindow } from '../driver/types';

export type { SendingWindow };

const DAY = 86_400_000;

/** The wall clock in `timezone` at a time, in epoch ms as if that clock were UTC. */
const wallClock = (timezone: string) => {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: 'numeric',
    day: 'numeric',
    hour: 'numeric',
    minute: 'numeric',
  });
  return (time: number) => {
    const at = Object.fromEntries(format.formatToParts(time).map((p) => [p.type, Number(p.value)]));
    return Date.UTC(at.year!, at.month! - 1, at.day, at.hour, at.minute);
  };
};

/**
 * When mail written at `now` can go out under these sending hours: null when a window is open
 * now, else the next opening. `drift` moves a day's windows by that many minutes, within the day;
 * it is given the day as midnight UTC.
 */
export function nextOpening(
  timezone: string,
  windows: SendingWindow[],
  now = new Date(),
  drift: (day: number) => number = () => 0,
): Date | null {
  const clock = wallClock(timezone);
  const local = clock(now.getTime());
  const today = local - (local % DAY);
  const minute = (local - today) / 60_000;
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = today + ahead * DAY;
    const weekday = (new Date(day).getUTCDay() + 6) % 7;
    const starts: number[] = [];
    for (const { days, startMinute, endMinute } of windows) {
      if (!days.includes(weekday) || startMinute >= endMinute) continue;
      const moved = Math.min(Math.max(drift(day), -startMinute), 1440 - endMinute);
      const start = startMinute + moved;
      if (ahead === 0 && start <= minute && minute < endMinute + moved) return null;
      if (ahead > 0 || start > minute) starts.push(start);
    }
    if (!starts.length) continue;
    const wall = day + Math.min(...starts) * 60_000;
    // The zone's offset on either side of a clock change near it.
    const times = [wall - DAY, wall + DAY]
      .map((near) => wall - (clock(near) - near))
      .sort((a, b) => a - b);
    // A time the clock skips opens as late as the skip made it.
    const opens = times.find((time) => time > now.getTime() && clock(time) === wall) ?? times[1]!;
    return new Date(opens);
  }
  return null;
}
