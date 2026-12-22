import {
  displayDay,
  displayTimezone,
  formatDateTime,
  formatInDisplayTimezone,
  fromDisplayTime,
  getBrowserTimezone,
} from '@/lib/timezones';
import { getLocale } from '@/paraglide/runtime';
import { m } from '@/paraglide/messages';
import { addDays } from 'date-fns';

const clock = (at: Date | string) => formatDateTime(at, { hour: 'numeric', minute: '2-digit' });
const daysFromNow = (at: Date | string) =>
  Math.round((Date.parse(displayDay(at)) - Date.parse(displayDay(Date.now()))) / 86_400_000);

/** "Fri, Dec 18, 8:00 AM". */
export const fullTime = (at: Date | string) =>
  formatDateTime(at, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });

/** "tomorrow, 8:00 AM" for today and tomorrow, else as `fullTime`. */
export const sendTime = (at: Date | string, join = m['outbox.dayAndTime']) => {
  const days = daysFromNow(at);
  if (days !== 0 && days !== 1) return fullTime(at);
  const day = new Intl.RelativeTimeFormat(getLocale().replace('_', '-'), {
    numeric: 'auto',
  }).format(days, 'day');
  return join({ day, time: clock(at) });
};

/** Whether a daily limit that stopped mail at `at` still holds: it is counted per UTC day. */
export const sameLimitDay = (at: string) =>
  displayDay(at) === displayDay(Date.now()) &&
  at.slice(0, 10) === new Date().toISOString().slice(0, 10);

/** "Goes out tomorrow at 8:00 AM". */
export const goesOut = (at: Date | string) =>
  m['outbox.goesOut']({ time: sendTime(at, m['outbox.dayAtTime']) });

/** The times Send later offers, soonest first; Monday only when that isn't tomorrow. */
export const suggestedTimes = (now = new Date()) => {
  const on = (days: number, time: string) =>
    fromDisplayTime(`${displayDay(addDays(now, days))}T${time}`);
  // 1 is Monday, 7 is Sunday.
  const toMonday = 8 - Number(formatInDisplayTimezone(now, 'i'));
  return [
    { label: m['outbox.tomorrowMorning'](), at: on(1, '08:00') },
    { label: m['outbox.tomorrowAfternoon'](), at: on(1, '13:00') },
    ...(toMonday > 1 ? [{ label: m['outbox.mondayMorning'](), at: on(toMonday, '08:00') }] : []),
  ];
};

/** "Eastern Time, from this device", or only the zone when the person set one in settings. */
export const zoneText = (at: Date | string) => {
  const zone =
    new Intl.DateTimeFormat(getLocale().replace('_', '-'), {
      timeZone: displayTimezone(),
      timeZoneName: 'longGeneric',
    })
      .formatToParts(new Date(at))
      .find((part) => part.type === 'timeZoneName')?.value ?? displayTimezone();
  return displayTimezone() === getBrowserTimezone() ? m['outbox.deviceZone']({ zone }) : zone;
};
