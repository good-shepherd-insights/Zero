import type { QueryClient, QueryKey, UseInfiniteQueryResult } from '@tanstack/react-query';

/**
 * One mailbox-wide refresh at a time.
 *
 * During a sync the server pushes one `zero_mail_get_thread` per changed thread (~1/s), and
 * each used to refetch the whole thread list, counts, drafts and sync status. The first call
 * runs immediately (new mail shows up with no added latency). Calls arriving until `pauseMs`
 * after it finished become a single run after that, so no update is ever dropped and no run
 * cancels the one before it.
 */
export function createCoalescedRunner(run: () => unknown, pauseMs: number) {
  let busy = false;
  let pending = false;

  const start = async () => {
    busy = true;
    pending = false;
    try {
      await run();
    } finally {
      setTimeout(() => {
        busy = false;
        if (pending) void start();
      }, pauseMs);
    }
  };

  return {
    trigger() {
      if (busy) pending = true;
      else void start();
    },
    cancel() {
      pending = false;
    },
  };
}

/** A request without an answer holds back the next refresh this long; the refresh then replaces it. */
const LOAD_LIMIT_MS = 30_000;

/** Waits for what these lists are loading, instead of cancelling it as `invalidateQueries` does. */
export const whenLoaded = (queryClient: QueryClient, lists: QueryKey[]) =>
  Promise.race([
    new Promise((resolve) => setTimeout(resolve, LOAD_LIMIT_MS)),
    Promise.all(
      lists.map((queryKey) =>
        queryClient.refetchQueries({ queryKey, fetchStatus: 'fetching' }, { cancelRefetch: false }),
      ),
    ),
  ]);

/**
 * Loads a list's next page. It goes before a refresh: that reads every loaded page, so on a deep
 * list waiting for it takes seconds. The refresh starts again after, so it finishes once the
 * scrolling rests or ends. The list's query needs `abortOnUnmount`: without it a cancelled refresh
 * goes on asking for the rest of its pages.
 */
export async function loadNextPage(
  queryClient: QueryClient,
  queryKey: QueryKey,
  query: Pick<
    UseInfiniteQueryResult<unknown, unknown>,
    'isLoading' | 'isFetching' | 'isFetchingNextPage' | 'hasNextPage' | 'fetchNextPage'
  >,
) {
  if (query.isLoading || query.isFetchingNextPage || !query.hasNextPage) return;
  const refreshing = query.isFetching;
  await query.fetchNextPage({ cancelRefetch: refreshing });
  if (refreshing) void queryClient.invalidateQueries({ queryKey });
}

export function refreshMailboxQueries(
  queryClient: QueryClient,
  keys: {
    /** Omit to leave thread details alone (e.g. when the changed thread was refreshed separately). */
    threads?: QueryKey;
    lists: QueryKey;
    counts: QueryKey;
    status?: QueryKey;
    draftDetails?: QueryKey;
    draftLists?: QueryKey;
  },
) {
  return Promise.all([
    ...(keys.threads ? [queryClient.invalidateQueries({ queryKey: keys.threads })] : []),
    queryClient.invalidateQueries({ queryKey: keys.lists }),
    queryClient.invalidateQueries({ queryKey: keys.counts }),
    ...(keys.draftDetails ? [queryClient.invalidateQueries({ queryKey: keys.draftDetails })] : []),
    ...(keys.draftLists ? [queryClient.invalidateQueries({ queryKey: keys.draftLists })] : []),
    ...(keys.status ? [queryClient.invalidateQueries({ queryKey: keys.status })] : []),
  ]);
}
