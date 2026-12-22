import { useActiveConnection } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import outbox from '@zero/server/outbox';

type Capabilities = NonNullable<ReturnType<typeof useActiveConnection>['data']>['capabilities'];

/** How far ahead a mailbox can send, itself or through its provider; undefined when it can't. */
export const scheduleDays = (capabilities: Capabilities | undefined) =>
  capabilities?.sending?.schedule?.maxDays ??
  (capabilities?.holds.includes('later') ? outbox.maxDaysAhead : undefined);

/** The active mailbox's scheduled mail. */
export const useScheduled = () => {
  const trpc = useTRPC();
  const { data: active } = useActiveConnection();
  const maxDays = scheduleDays(active?.capabilities);
  const query = useQuery(
    trpc.sending.scheduled.queryOptions(undefined, {
      enabled: maxDays !== undefined,
      refetchInterval: 60_000,
    }),
  );
  return { ...query, maxDays };
};
