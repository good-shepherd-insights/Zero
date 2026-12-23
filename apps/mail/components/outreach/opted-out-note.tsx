import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { useConnections } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { nameList } from '@/lib/outreach/left-out';
import { m } from '@/paraglide/messages';

type Mailbox = NonNullable<ReturnType<typeof useConnections>['data']>['connections'][number];

/** Above the composer's Send button: which recipients won't get it, as they opted out. */
export function OptedOutNote({
  from,
  emails,
  nameOf,
}: {
  from?: Pick<Mailbox, 'id' | 'capabilities'> | null;
  emails: string[];
  nameOf: (email: string) => string;
}) {
  const trpc = useTRPC();
  const { data } = useQuery(
    trpc.sending.optedOut.queryOptions(
      { connectionId: from?.id ?? '', emails },
      {
        enabled: !!from?.capabilities?.sending?.suppressions && !!emails.length,
        placeholderData: keepPreviousData,
      },
    ),
  );
  // Asked again for every change: who was taken off meanwhile isn't named.
  const left = data?.filter((email) => emails.includes(email));
  if (!left?.length) return null;
  return (
    <p role="status" className="text-muted-foreground text-xs">
      {m['sending.optedOut']({ names: nameList(left.map(nameOf)) })}
    </p>
  );
}
