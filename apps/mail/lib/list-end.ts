import type { IGetThreadsResponse } from '../../server/src/lib/driver/types';

/**
 * What the end of the mail list says about mail it doesn't show. `page`: the last page; `plain`: a
 * folder without a search or filter; `app`: where a mailbox that keeps recent mail only has the
 * rest.
 */
export const listEnd = ({
  page,
  hasMore,
  empty,
  plain,
  app,
}: {
  page?: Pick<IGetThreadsResponse, 'incomplete' | 'older'>;
  hasMore: boolean;
  empty: boolean;
  plain: boolean;
  app?: string;
}): 'older' | 'unfinished' | 'moreMatches' | null => {
  if (!page || hasMore) return null;
  if (page.incomplete) return empty ? (app ? 'unfinished' : null) : 'moreMatches';
  return plain && app && page.older ? 'older' : null;
};
