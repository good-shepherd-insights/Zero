import { fromZonedTime, toZonedTime } from 'date-fns-tz';

/** A weekly sending window: 0 is Monday, minutes past local midnight. */
export type Window = { days: number[]; startMinute: number; endMinute: number };

/**
 * When mail written at `now` can go out under these sending hours: null when a window is open
 * now, else the next opening (ignoring the rule's jitter, so it is an estimate).
 */
export function nextOpening(timezone: string, windows: Window[], now = new Date()): Date | null {
  const local = toZonedTime(now, timezone);
  const today = (local.getDay() + 6) % 7;
  const minute = local.getHours() * 60 + local.getMinutes();
  const open = (w: Window, day: number) => w.days.includes(day);
  if (windows.some((w) => open(w, today) && w.startMinute <= minute && minute < w.endMinute))
    return null;
  for (let ahead = 0; ahead <= 7; ahead++) {
    const day = (today + ahead) % 7;
    const starts = windows
      .filter((w) => open(w, day) && w.startMinute < w.endMinute)
      .map((w) => w.startMinute)
      .filter((start) => ahead > 0 || start > minute)
      .sort((a, b) => a - b);
    const [first] = starts;
    if (first !== undefined) {
      const wall = new Date(local);
      wall.setDate(wall.getDate() + ahead);
      wall.setHours(0, first, 0, 0);
      return fromZonedTime(wall, timezone);
    }
  }
  return null;
}
