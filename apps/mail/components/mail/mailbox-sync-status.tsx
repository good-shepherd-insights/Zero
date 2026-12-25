import { useActiveConnection, useSignedOut } from '@/hooks/use-connections';
import { WarningNote } from '@/components/getting-started/warning-note';
import { ArrowDownToLine, Check, Pause } from 'lucide-react';
import { mailboxSyncView } from '@/lib/mailbox-sync-view';
import { getReconnectPath } from '@/lib/auth-recovery';
import { useRestartImport } from '@/hooks/use-threads';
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

/** Above the mail list: that mail is still coming in, or why it can't. */
export function MailboxSyncStatus() {
  const { data: connection } = useActiveConnection();
  const { folder } = useParams();
  const sync = useMailboxSync();
  const restart = useRestartImport();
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
  if (sync.state === 'stoppedAgain')
    return (
      <WarningNote title={m['mailImport.stoppedAgainTitle']()}>
        <span className="text-muted-foreground">{m['mailImport.stoppedAgainText']()}</span>
      </WarningNote>
    );
  if (sync.state === 'stopped')
    return (
      <WarningNote title={m['mailImport.stoppedTitle']()}>
        <span className="text-muted-foreground">{m['mailImport.stoppedText']()}</span>
        <Button
          size="sm"
          className="mt-3 flex w-fit max-md:h-11"
          disabled={restart.isPending}
          onClick={() => restart.mutate()}
        >
          {m['mailImport.start']()}
        </Button>
      </WarningNote>
    );
  return (
    <ImportLine
      key={`${connection.id}/${folder}`}
      connectionId={connection.id}
      state={sync.state}
      again={restart.isSuccess}
      stored={sync.stored}
      total={sync.total}
    />
  );
}

function ImportLine({
  connectionId,
  state,
  again,
  stored,
  total,
}: {
  connectionId: string;
  state: 'first' | 'coming' | 'paused' | 'done';
  /** This person just started it again. */
  again: boolean;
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
    coming: [
      ArrowDownToLine,
      again ? m['mailImport.comingAgain']() : m['mailImport.coming'](),
      progress,
    ] as const,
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
