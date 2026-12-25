import { useActiveConnection, useSignedOut } from '@/hooks/use-connections';
import { WarningNote } from '@/components/getting-started/warning-note';
import { ArrowDownToLine, Check, Pause } from 'lucide-react';
import { mailboxSyncView } from '@/lib/mailbox-sync-view';
import { getReconnectPath } from '@/lib/auth-recovery';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Link, useParams } from 'react-router';
import { useEffect, useState } from 'react';
import { m } from '@/paraglide/messages';

/** How far the open mailbox's first import is, and whether it must sign in again. */
export const useMailboxSync = () => {
  const trpc = useTRPC();
  const { data: connection } = useActiveConnection();
  const signedOut = useSignedOut();
  // Pushed when it changes, see NotificationProvider.
  const { data } = useQuery(
    trpc.mail.syncStatus.queryOptions(undefined, {
      enabled: !!connection,
      staleTime: Infinity,
    }),
  );
  if (signedOut) return { state: 'signedOut', stored: 0 } as const;
  return data ? mailboxSyncView(data) : null;
};

/** Above the mail list: that mail is still coming in, or that it can't until the next sign-in. */
export function MailboxSyncStatus() {
  const { data: connection } = useActiveConnection();
  const { folder } = useParams();
  const sync = useMailboxSync();
  if (!connection || !sync) return null;
  if (sync.state === 'signedOut')
    return (
      <WarningNote title={m['mailImport.signInTitle']()}>
        <span className="text-muted-foreground">{m['mailImport.signInText']()}</span>
        <Button asChild size="sm" className="mt-3 flex w-fit max-md:h-11">
          <Link
            to={
              connection.capabilities?.reconnect === 'oauth'
                ? getReconnectPath(connection.providerId, connection.email)
                : '/settings/connections'
            }
          >
            {m['mailImport.signIn']()}
          </Link>
        </Button>
      </WarningNote>
    );
  // The notice for a mailbox its provider stopped goes here once its design is approved.
  if (sync.state === 'stopped') return null;
  return (
    <ImportLine
      key={`${connection.id}/${folder}`}
      connectionId={connection.id}
      state={sync.state}
      stored={sync.stored}
      total={sync.total}
    />
  );
}

function ImportLine({
  connectionId,
  state,
  stored,
  total,
}: {
  connectionId: string;
  state: 'first' | 'coming' | 'paused' | 'done';
  stored: number;
  total?: number;
}) {
  // "All your mail is here" shows once, to who saw it coming in, until they open another folder.
  const [doneShown, setDoneShown] = useState(false);
  const done = state === 'done';
  useEffect(() => {
    const key = `mail-coming-in:${connectionId}`;
    if (!done) return localStorage.setItem(key, 'true');
    if (!localStorage.getItem(key)) return;
    localStorage.removeItem(key);
    setDoneShown(true);
  }, [connectionId, done]);
  if (done && !doneShown) return null;

  const count = stored.toLocaleString();
  const progress =
    total === undefined
      ? m['mailImport.soFar']({ count })
      : m['mailImport.ofTotal']({ count, total: total.toLocaleString() });
  const [Icon, title, detail] = {
    first: [ArrowDownToLine, m['mailImport.first'](), ''] as const,
    coming: [ArrowDownToLine, m['mailImport.coming'](), progress] as const,
    paused: [Pause, m['mailImport.paused'](), stored ? progress : ''] as const,
    done: [
      Check,
      m['mailImport.done'](),
      m['mailImport.conversations']({ count: stored }),
    ] as const,
  }[state];
  return (
    <div
      role="status"
      className="text-muted-foreground flex min-h-10 shrink-0 items-center gap-2.5 border-b px-4 py-2 text-[13px] leading-5"
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <p className="text-foreground flex-1">{title}</p>
      {detail && <p className="shrink-0 tabular-nums">{detail}</p>}
    </div>
  );
}
