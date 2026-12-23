/** What the app says about marketing email that waits, was sent now, or is about to be sent. */
import { nextOpening } from '@zero/server/sending-hours';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '@zero/server/trpc';
import { heldText } from '@/lib/outbox-text';
import { goesOut } from '@/lib/send-times';
import { m } from '@/paraglide/messages';
import { when } from './rules';

type Outputs = inferRouterOutputs<AppRouter>;
type Hours = Extract<Outputs['sending']['rules'][number], { kind: 'hours' }>;

/** One notice for a press of Send now, however many emails it was for. */
export const sentNowText = (answers: Outputs['sending']['sendNow']) => {
  const failed = answers.find((answer) => answer.is === 'notSent');
  if (failed)
    return {
      is: 'error' as const,
      text:
        failed.reason === 'heldEmailNotFound'
          ? m['errors.heldEmailNotFound']()
          : heldText(failed.reason),
    };
  const waiting = answers.filter((answer) => answer.is === 'waiting');
  if (!waiting.length) return { is: 'success' as const, text: m['sending.sent']() };
  const [next] = waiting.flatMap(({ at }) => at ?? []).sort();
  if (!next) return { is: 'message' as const, text: m['sending.waiting']() };
  return {
    is: 'message' as const,
    text: answers.length === 1 ? goesOut(next) : m['sending.nextOut']({ time: when(next) }),
  };
};

/** Beside Send: when the email will really go, and what is left to send. One time at most. */
export const sendingNotes = (
  usage: Outputs['mail']['sendingStatus'] | undefined,
  hours: Hours | undefined,
  queue: boolean,
) => {
  // Paused, or its domain isn't live yet: nothing can go, so no word of when.
  if (usage && !usage.active) return [];
  if (usage && usage.sentThisMonth >= usage.monthlyLimit) return [m['sending.noSendsLeftMonth']()];
  const now = new Date();
  const resumes = usage?.resumesAt ? new Date(usage.resumesAt) : null;
  // Read before a new day began: yesterday's count says nothing about today.
  const over = !!resumes && resumes <= now;
  const opens = hours?.enabled
    ? nextOpening(hours.timezone, hours.windows, over ? now : (resumes ?? now))
    : null;
  if (resumes && !over)
    return [m['sending.dayLimitQueue']({ time: when((opens ?? resumes).toISOString()) })];
  const left = usage && !over ? Math.max(0, usage.dailyLimit - usage.sentToday) : null;
  const notes: string[] = [];
  if (opens)
    notes.push(
      (queue ? m['sending.outsideHoursQueue'] : m['sending.outsideHours'])({
        time: when(opens.toISOString()),
      }),
    );
  if (left !== null)
    notes.push(left > 0 ? m['sending.sendsLeft']({ count: left }) : m['sending.noSendsLeft']());
  return notes;
};
