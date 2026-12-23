/**
 * The first query that never loaded, to show its error in place of the page. A refetch that fails
 * later keeps the data on screen, so a form being typed into stays.
 */
export const loadFailure = <Query extends { isLoadingError: boolean }>(queries: Query[]) =>
  queries.find((query) => query.isLoadingError);
