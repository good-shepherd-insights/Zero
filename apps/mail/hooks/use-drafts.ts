import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { useSession } from '@/lib/auth-client';
import { useCallback } from 'react';

/** Shared by the query and by intent prefetches, so a prefetched draft is reused as-is. */
export const DRAFT_STALE_MS = 1000 * 60 * 60;

export const useDraft = (id: string | null) => {
  const { data: session } = useSession();
  const trpc = useTRPC();
  const draftQuery = useQuery(
    trpc.drafts.get.queryOptions(
      { id: id! },
      { enabled: !!session?.user.id && !!id, staleTime: DRAFT_STALE_MS },
    ),
  );
  return draftQuery;
};

/** Asks again for every list, count and conversation that shows drafts, after some were added or went. */
export const useDraftsChanged = () => {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useCallback(
    () =>
      Promise.all(
        [
          trpc.drafts.list.queryKey(),
          trpc.drafts.forThread.pathKey(),
          trpc.mail.listThreads.pathKey(),
          trpc.mail.count.queryKey(),
          trpc.mail.get.pathKey(),
        ].map((queryKey) => queryClient.invalidateQueries({ queryKey })),
      ),
    [queryClient, trpc],
  );
};
