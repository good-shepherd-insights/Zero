import { useActiveConnection } from './use-connections';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';

import { m } from '@/paraglide/messages';

export const useThreadNotes = (threadId: string) => {
  const trpc = useTRPC();
  const { data: activeConnection } = useActiveConnection();

  const noteQuery = useQuery(
    trpc.notes.list.queryOptions(
      { threadId },
      {
        enabled: !!activeConnection?.id && !!threadId,
        staleTime: 1000 * 60 * 5, // 5 minutes
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        meta: {
          customError: m['common.notes.errors.failedToLoadNotes'](),
        },
      },
    ),
  );

  return noteQuery;
};
