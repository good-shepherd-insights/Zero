/** No data does not necessarily mean loading: failed/empty reads need a retry UI. */
export function getMailLoadState(query: {
  hasData: boolean;
  isError: boolean;
  isPending: boolean;
  isFetching: boolean;
  /** The email is not stored yet, and whether bringing it here has stopped. */
  importing?: boolean;
  importBlocked?: boolean;
  /** The mailbox must sign in again: until then a retry can't bring anything. */
  signedOut?: boolean;
}): 'ready' | 'loading' | 'error' | 'unavailable' {
  if (query.hasData) return 'ready';
  if (query.isFetching || query.signedOut) return 'loading';
  if (query.isError || query.importBlocked) return 'error';
  if (query.isPending || query.importing) return 'loading';
  return 'unavailable';
}
