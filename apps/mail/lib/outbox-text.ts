import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@zero/server/trpc';
import { m } from '@/paraglide/messages';

export type HeldStatus = NonNullable<inferRouterOutputs<AppRouter>['sending']['outcome']>;
type Reason = NonNullable<HeldStatus['reason']>;

const REASONS: Record<
  Exclude<Reason, 'partly' | 'partlyUnclear' | 'canceled' | 'emailTooLarge'>,
  () => string
> = {
  dayLimit: m['outbox.reasonDayLimit'],
  monthLimit: m['outbox.reasonMonthLimit'],
  reconnect: m['outbox.reasonReconnect'],
  refused: m['outbox.reasonRefused'],
  draftGone: m['outbox.reasonDraftGone'],
  addressNotFound: m['outbox.reasonAddressGone'],
  noPostalAddress: m['outbox.reasonNoPostalAddress'],
  optedOut: m['outbox.reasonOptedOut'],
  waitedTooLong: m['outbox.reasonWaitedTooLong'],
  unavailable: m['outbox.reasonUnavailable'],
  mailMissing: m['outbox.reasonMailMissing'],
};

/** Why a held email did not go, or what is unsure about it. */
export const heldText = (reason: Reason | null | undefined, inDrafts = false) => {
  if (reason === 'partly') return m['outbox.partly']();
  if (reason === 'partlyUnclear') return m['outbox.partlyUnclear']();
  if (reason === 'canceled') return m['outbox.canceled']();
  if (reason === 'emailTooLarge') return m['errors.emailTooLarge']();
  if (!reason) return m['outbox.unconfirmed']();
  const say = inDrafts ? m['outbox.notSentDraft'] : m['outbox.notSent'];
  // A newer server may give a reason this build has no text for.
  return say({ reason: (REASONS[reason] ?? m['errors.unexpected'])() });
};
