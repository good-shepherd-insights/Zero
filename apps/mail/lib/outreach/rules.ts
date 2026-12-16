/** Words and helpers shared by the Sending folders, the composer note and Settings › Sending. */
import type { inferRouterInputs } from '@trpc/server';
import type { AppRouter } from '@zero/server/trpc';
import { m } from '@/paraglide/messages';
import { addDays } from 'date-fns';

/** Where a pace limit counts sends, as the server's rule input defines it. */
export type Scope = Extract<
  inferRouterInputs<AppRouter>['sending']['saveRule'],
  { kind: 'limit' }
>['scope'];

export const scopeText = (scope: Scope) =>
  ({
    from_address: m['sending.scopeFromAddress'],
    from_domain: m['sending.scopeFromDomain'],
    to_address: m['sending.scopeToAddress'],
    to_domain: m['sending.scopeToDomain'],
    rule: m['sending.scopeRule'],
  })[scope]();

/** The periods a new pace limit offers. */
export const PERIODS = [
  { seconds: 60, word: m['sending.periodMinute'], pace: m['sending.perMinute'] },
  { seconds: 3600, word: m['sending.periodHour'], pace: m['sending.perHour'] },
  { seconds: 86_400, word: m['sending.periodDay'], pace: m['sending.perDay'] },
  { seconds: 604_800, word: m['sending.periodWeek'], pace: m['sending.perWeek'] },
] as const;

/** "20 an hour from this mailbox", or "20 every 90 minutes …" for a period without a word. */
export const limitText = (rule: { amount: number; perSeconds: number; scope: Scope }) => {
  const period = PERIODS.find((p) => p.seconds === rule.perSeconds);
  const pace = period
    ? period.pace({ count: rule.amount })
    : m['sending.perMinutes']({ count: rule.amount, minutes: Math.round(rule.perSeconds / 60) });
  return m['sending.limitRule']({ pace, scope: scopeText(rule.scope) });
};

/** Short weekday names, Monday first, in the viewer's language. */
export const days = () =>
  Array.from({ length: 7 }, (_, day) =>
    new Date(Date.UTC(2024, 0, 1 + day)).toLocaleDateString(undefined, {
      weekday: 'short',
      timeZone: 'UTC',
    }),
  );

/** "9:00 AM" from minutes past midnight. */
export const clock = (minute: number) =>
  new Date(Date.UTC(2000, 0, 1, Math.floor(minute / 60), minute % 60)).toLocaleTimeString(
    undefined,
    { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' },
  );

/** "9:00 AM", or "Thu, Jan 4, 9:00 AM" past today. */
export const when = (iso: string) => {
  const date = new Date(iso);
  const today = date.toDateString() === new Date().toDateString();
  return date.toLocaleString(undefined, {
    ...(today ? {} : { weekday: 'short', month: 'short', day: 'numeric' }),
    hour: 'numeric',
    minute: '2-digit',
  });
};

/** The value a datetime-local input takes for a time in milliseconds, in the viewer's zone. */
export const localInput = (ms: number) =>
  new Date(ms - new Date(ms).getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

/** min and max for a send-time input: now until the provider's scheduling limit. */
export const scheduleBounds = (maxDays: number) => ({
  min: localInput(Date.now()),
  max: localInput(addDays(Date.now(), maxDays).getTime()),
});

export const errorText = (error: unknown) =>
  error instanceof Error ? error.message : m['sending.error']();
