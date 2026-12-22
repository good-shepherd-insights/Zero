import { formatInTimeZone, getTimezoneOffset } from 'date-fns-tz';
import { useEffect, useSyncExternalStore } from 'react';
import { getLocale } from '@/paraglide/runtime';

const zoneOf = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
// shortcut: the browser zone is read once a minute (refreshBrowserTimezone), so a device moving
// zones shows the new one within a minute.
let browserTimezone = zoneOf();
export const refreshBrowserTimezone = () => {
  browserTimezone = zoneOf();
};
export const getBrowserTimezone = () => browserTimezone;

/** The saved Timezone setting; '' is Device time, which follows the browser. */
let savedTimezone = '';
/** Applies the saved setting. A zone this browser can't format reads as Device time. */
export const setDisplayTimezone = (timezone = '') => {
  try {
    if (timezone) new Intl.DateTimeFormat(undefined, { timeZone: timezone });
    savedTimezone = timezone;
  } catch {
    console.warn('[timezone] unknown saved timezone, using device time', timezone);
    savedTimezone = '';
  }
};
export const displayTimezone = () => savedTimezone || browserTimezone;

const zoneListeners = new Set<() => void>();
const onZoneChange = (listener: () => void) => {
  zoneListeners.add(listener);
  return () => zoneListeners.delete(listener);
};
/** Applies the saved zone before children render, then redraws mounted dates drawn in the old one. */
export const useSavedTimezone = (timezone = '') => {
  setDisplayTimezone(timezone);
  useEffect(() => zoneListeners.forEach((redraw) => redraw()), [timezone]);
};
/** For a memoized view that shows dates: it redraws when the zone changes. */
export const useDisplayTimezone = () => useSyncExternalStore(onZoneChange, displayTimezone);

const appLocale = () => getLocale().replace('_', '-');

/** Every date and time the app shows goes through here: the app's language, the user's zone. */
export const formatDateTime = (date: Date | string | number, options: Intl.DateTimeFormatOptions) =>
  new Date(date).toLocaleString(appLocale(), { timeZone: displayTimezone(), ...options });

const timeAgoUnits: [Intl.RelativeTimeFormatUnit, number][] = [
  ['year', 31_536_000],
  ['month', 2_592_000],
  ['day', 86_400],
  ['hour', 3_600],
  ['minute', 60],
  ['second', 1],
];
/** "5 minutes ago" in the app's language, in the largest whole unit, as date-fns' strict form. */
export const formatTimeAgo = (date: Date | string | number) => {
  const seconds = (Date.now() - new Date(date).getTime()) / 1000;
  const [unit, size] =
    timeAgoUnits.find(([, size]) => Math.abs(seconds) >= size) ?? timeAgoUnits.at(-1)!;
  return new Intl.RelativeTimeFormat(appLocale()).format(-Math.round(seconds / size), unit);
};

/** date-fns pattern formatting in the user's timezone, e.g. 'yyyy-MM-dd' to compare days. */
export const formatInDisplayTimezone = (date: Date | string | number, pattern: string) =>
  formatInTimeZone(date, displayTimezone(), pattern);

/** The calendar day ('2026-01-31') of a moment, in the user's timezone. */
export const displayDay = (date: Date | string | number) =>
  formatInDisplayTimezone(date, 'yyyy-MM-dd');

/** The value a datetime-local input shows for a moment, in the user's timezone. */
export const toDisplayTime = (date: Date | string | number) =>
  formatInDisplayTimezone(date, "yyyy-MM-dd'T'HH:mm");

/**
 * A wall-clock time typed by the user ('2026-03-08T02:30'), read in their timezone, the same on
 * any device. A repeated time (fall back) is the first; a skipped one (spring forward) moves
 * forward by the gap, so 02:30 reads as 03:30.
 */
export const fromDisplayTime = (wallTime: string) => {
  const timezone = displayTimezone();
  const clock = wallTime.slice(0, 16);
  const wall = Date.parse(`${clock}Z`);
  const day = 86_400_000;
  // The zone's offsets a day either side differ only across a daylight-saving change.
  const candidates = [wall - day, wall + day].map(
    (near) => wall - getTimezoneOffset(timezone, near),
  );
  const exact = candidates.filter((at) => toDisplayTime(at) === clock);
  return new Date(exact.length ? Math.min(...exact) : candidates[0]!);
};
