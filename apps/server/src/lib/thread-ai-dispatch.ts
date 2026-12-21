import type { gmail_v1 } from '@googleapis/gmail';

/**
 * A single history delta adding more threads than this is treated as a backfill
 * (reconnect, bulk import, filter replay) and skips the AI workflow.
 */
export const LIVE_AI_THREAD_LIMIT = 50;

const SKIPPED_LABELS = new Set([
  'SENT',
  'DRAFT',
  'SPAM',
  'TRASH',
  'CATEGORY_PROMOTIONS',
  'CATEGORY_SOCIAL',
]);

/** Outcome of a live AI run, reported back to the mailbox that dispatched it. */
export type LiveRunResult = {
  status: 'done' | 'retry' | 'skipped';
  /** The auto-draft workflow ran (successfully or not); retries must not repeat it. */
  draftAttempted: boolean;
  reason?: string;
};

/**
 * Whether a finished run is done or retried: any failed step retries it (failAiRun backs off and
 * caps attempts), as does a summary that was due and is missing. A retry skips finished work:
 * the stored summary and vectors are found again, and a tried draft is not redone.
 */
export const liveRunStatus = (
  failedSteps: number,
  summaryDue: boolean,
  summary: string | null | undefined,
): 'done' | 'retry' => (failedSteps > 0 || (summaryDue && !summary) ? 'retry' : 'done');

/**
 * Serializes work on one runner instance and coalesces callers that arrive while an
 * equivalent task is still waiting to start: they share that task's result instead
 * of queueing a duplicate run.
 */
export class RunCoalescer {
  private tail: Promise<unknown> = Promise.resolve();
  private waiting = new Map<string, Promise<unknown>>();

  run<T>(key: string, task: () => Promise<T>): Promise<T> {
    const existing = this.waiting.get(key);
    if (existing) return existing as Promise<T>;
    const next = this.tail.then(() => {
      this.waiting.delete(key);
      return task();
    });
    this.waiting.set(key, next);
    this.tail = next.catch(() => {});
    return next;
  }
}

/**
 * Picks the threads from a Gmail history delta that should run the AI workflow:
 * threads that received a message from someone else. Mail the user sent, drafts,
 * spam, trash, promotions and social updates are skipped. Returns none when the
 * delta looks like a backfill.
 */
export function selectAiThreads(
  history: Pick<gmail_v1.Schema$History, 'messagesAdded'>[],
  limit = LIVE_AI_THREAD_LIMIT,
): string[] {
  const threads = new Set<string>();
  for (const entry of history) {
    for (const added of entry.messagesAdded ?? []) {
      const threadId = added.message?.threadId;
      if (!threadId) continue;
      if (added.message?.labelIds?.some((id) => SKIPPED_LABELS.has(id))) continue;
      threads.add(threadId);
    }
  }
  return threads.size > limit ? [] : [...threads];
}
