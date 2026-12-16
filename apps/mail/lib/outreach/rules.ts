/** Plain words for sending rules, shared by the Sending folders and Settings › Sending. */
export type Scope = 'rule' | 'from_address' | 'from_domain' | 'to_address' | 'to_domain';

export const SCOPES: Record<Scope, string> = {
  from_address: 'from this mailbox',
  from_domain: 'from this domain',
  to_address: 'to any one person',
  to_domain: 'to any one company',
  rule: 'from the whole business',
};

export const PERIODS = [
  { seconds: 60, word: 'a minute' },
  { seconds: 3600, word: 'an hour' },
  { seconds: 86_400, word: 'a day' },
  { seconds: 604_800, word: 'a week' },
] as const;

/** "20 an hour", or "20 every 90 minutes" for a period without a word. */
export const paceAmount = (amount: number, perSeconds: number) => {
  const period = PERIODS.find((p) => p.seconds === perSeconds);
  return period
    ? `${amount.toLocaleString()} ${period.word}`
    : `${amount.toLocaleString()} every ${Math.round(perSeconds / 60)} minutes`;
};

export const DAYS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

/** "9:00 AM" from minutes past midnight. */
export const clock = (minute: number) =>
  new Date(Date.UTC(2000, 0, 1, Math.floor(minute / 60), minute % 60)).toLocaleTimeString(
    undefined,
    { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' },
  );

/** "9:00 AM", or "Thu 9:00 AM" past today. */
export const when = (iso: string) => {
  const date = new Date(iso);
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return date.toDateString() === new Date().toDateString()
    ? time
    : `${date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })} ${time}`;
};
