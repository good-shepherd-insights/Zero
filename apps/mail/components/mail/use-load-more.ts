import type { UseInfiniteQueryResult } from '@tanstack/react-query';
import { useCallback, useEffect, type RefObject } from 'react';
import type { VListHandle } from 'virtua';

/**
 * Asks for a list's next page while fewer than `ahead` rows are left below the screen. Runs on
 * scroll (the returned check), and by itself once the list has its size, when that changes and
 * after each page, so a tall screen fills. After a failure only a scroll or a refresh that works
 * asks again: a server that is down is not asked without end.
 */
export function useLoadMore({
  query: { isError, isFetchingNextPage, hasNextPage },
  count,
  ahead,
  loadMore,
  list,
  area,
}: {
  query: Pick<
    UseInfiniteQueryResult<unknown, unknown>,
    'isError' | 'isFetchingNextPage' | 'hasNextPage'
  >;
  count: number;
  ahead: number;
  loadMore: () => unknown;
  list: RefObject<VListHandle | null>;
  /** What gives the list its height; there before the list is. */
  area: RefObject<HTMLElement | null>;
}) {
  const check = useCallback(() => {
    if (list.current && count - 1 - list.current.findEndIndex() < ahead) void loadMore();
  }, [list, count, ahead, loadMore]);

  useEffect(() => {
    if (isError || isFetchingNextPage || !hasNextPage || !area.current) return;
    // Reports the size right away, and after the list's own observer, which is older.
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.height) check();
    });
    observer.observe(area.current);
    return () => observer.disconnect();
  }, [area, check, isError, isFetchingNextPage, hasNextPage]);

  return check;
}
