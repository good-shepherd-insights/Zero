import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { WarningNote } from '@/components/getting-started/warning-note';
import { subtleButton } from '@/components/settings/settings-ui';
import { useActiveConnection } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { isManager, managers } from '@/lib/team';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

/** Above the mail list while its mailbox can't send, and who can change that. Never closed. */
export function PausedNote() {
  const trpc = useTRPC();
  const { data: mailbox } = useActiveConnection();
  const { data: sending } = useQuery(trpc.mail.sendingStatus.queryOptions());
  const paused = sending?.paused;
  const { data: team, isPending } = useQuery(
    trpc.team.get.queryOptions(undefined, { enabled: !!paused }),
  );
  if (!paused || !mailbox || isPending) return null;
  const names = managers(team?.members ?? []).map((person) => person.name || person.email);
  const own = isManager(team?.myRole);
  return (
    <WarningNote title={m['pausedSending.title']()}>
      <span className="text-muted-foreground">
        {m['pausedSending.why'](paused)}{' '}
        {own
          ? m['pausedSending.checkFirst']()
          : names.length > 0 &&
            m['pausedSending.askAdmin']({
              names: new Intl.ListFormat(undefined, { type: 'disjunction' }).format(names),
            })}
      </span>
      {own && <TurnSendingOn connectionIds={[mailbox.id]} className="mt-2.5 flex" />}
    </WarningNote>
  );
}

/** Lets paused mailboxes send again: for the owner and admins of the business that holds them. */
export function TurnSendingOn({
  connectionIds,
  className,
}: {
  connectionIds: string[];
  className?: string;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { mutate, isPending } = useMutation(
    trpc.team.reactivateMailbox.mutationOptions({
      onError: (error) => void toast.error(errorText(error)),
      onSettled: () =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: trpc.mail.sendingStatus.queryKey() }),
          queryClient.invalidateQueries({ queryKey: trpc.team.get.queryKey() }),
        ]),
    }),
  );
  return (
    <Button
      variant="ghost"
      className={cn(subtleButton, 'max-md:h-10', className)}
      disabled={isPending}
      onClick={() => connectionIds.forEach((connectionId) => mutate({ connectionId }))}
    >
      {m['pausedSending.turnOn']()}
    </Button>
  );
}
