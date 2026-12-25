import type { Outputs } from '@zero/server/trpc';

/**
 * A provider's allowance per minute makes the import wait up to a minute at a time; only a longer
 * wait is a pause worth telling.
 */
const PAUSE_MS = 2 * 60_000;

/**
 * What to say about a mailbox's first import. `total` is known only once the mailbox has been
 * read to the end.
 */
export type MailboxSyncView = {
  state: 'first' | 'coming' | 'paused' | 'done' | 'stopped' | 'stoppedAgain' | 'signedOut';
  stored: number;
  total?: number;
};

export function mailboxSyncView(
  data: Pick<
    Outputs['mail']['syncStatus'],
    | 'importedThreads'
    | 'remainingThreads'
    | 'reconciling'
    | 'paused'
    | 'reason'
    | 'retryAt'
    | 'backfillResumeAt'
  > & {
    /** Missing in answers a browser kept from before this field existed. */
    imported?: boolean;
    refusals?: number;
    quota: { retryAt: number } | null;
  },
  now = Date.now(),
): MailboxSyncView | null {
  const stored = data.importedThreads;
  if (data.paused)
    return {
      state:
        data.reason === 'reauth_required'
          ? 'signedOut'
          : (data.refusals ?? 0) > 1
            ? 'stoppedAgain'
            : 'stopped',
      stored,
    };
  if (data.imported === undefined) return null;
  // One the provider refused stays out, so then not all mail is here.
  if (data.imported)
    return data.remainingThreads || data.reconciling ? null : { state: 'done', stored };

  const total = data.reconciling ? undefined : stored + data.remainingThreads;
  const limited = data.reason === 'quota_deferred' || data.reason === 'rate_limited';
  const resumes = Math.max(
    data.backfillResumeAt,
    data.quota?.retryAt ?? 0,
    limited ? data.retryAt : 0,
  );
  if (resumes - now > PAUSE_MS) return { state: 'paused', stored, total };
  return { state: stored ? 'coming' : 'first', stored, total };
}
