import { isTRPCClientError } from '@trpc/client';

/**
 * The first query that never loaded, to show its error in place of the page. A refetch that fails
 * later keeps the data on screen, so a form being typed into stays.
 */
export const loadFailure = <Query extends { isLoadingError: boolean }>(queries: Query[]) =>
  queries.find((query) => query.isLoadingError);

/**
 * The signed-in pages: shown once every read they need loaded, else the read that never loaded.
 * Waiting instead of showing that error loops: the pages mount, each asks again, the new ask
 * unmounts them, and so on, hundreds of times a second for as long as the read fails.
 */
export const pagesState = <Query extends { isPending: boolean; isLoadingError: boolean }>(
  queries: Query[],
) => {
  const failed = loadFailure(queries);
  return { failed, show: !failed && !queries.some((query) => query.isPending) };
};

/**
 * For a read every page waits on: one more ask after a dropped request or a server error, so a
 * blip doesn't put Try again in place of the whole app. Not after a refusal, an expired login
 * (it goes to sign-in) or a rate limit (asking again makes it worse).
 */
export const retryOnce = (failures: number, error: unknown) => {
  const status = isTRPCClientError(error) ? error.data?.httpStatus : undefined;
  return failures < 1 && (!status || status >= 500);
};
