import { keepPreviousData, useMutation, useQuery } from '@tanstack/react-query';
import { ghostButton, subtleButton } from '@/components/settings/settings-ui';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { ContactAvatar } from '@/components/contacts/contact-avatar';
import { goesOut, sameLimitDay, sendTime } from '@/lib/send-times';
import { SidebarToggle } from '@/components/ui/sidebar-toggle';
import { useActiveConnection } from '@/hooks/use-connections';
import { PickTime } from '@/components/create/send-later';
import { LoadFailed } from '@/components/ui/load-failed';
import { leftOutNotice } from '@/lib/outreach/left-out';
import { useHeldSends } from '@/hooks/use-held-sends';
import { useTRPC } from '@/providers/query-provider';
import { useScheduled } from '@/hooks/use-scheduled';
import { Button } from '@/components/ui/button';
import { heldText } from '@/lib/outbox-text';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { Clock } from 'lucide-react';
import { Link } from 'react-router';
import { useState } from 'react';
import { toast } from 'sonner';

type Email = NonNullable<ReturnType<typeof useScheduled>['data']>[number];

/** Mail waiting for its time, and mail that didn't go or may not have. */
export function Scheduled() {
  const trpc = useTRPC();
  const { data: emails, isError, error, refetch, isSuccess, maxDays } = useScheduled();
  const { refresh, openDraft } = useHeldSends();
  const { data: active } = useActiveConnection();
  const { data: people } = useQuery(
    trpc.contacts.names.queryOptions(
      { connectionId: active?.id ?? '', emails: [...new Set(emails?.flatMap(({ to }) => to))] },
      { enabled: !!active && !!emails?.length, placeholderData: keepPreviousData },
    ),
  );
  const names = new Map(people?.map(({ email, name }) => [email, name]));
  const nameOf = (email = '') => names.get(email.toLowerCase());
  const { data: usage } = useQuery(
    trpc.mail.sendingStatus.queryOptions(undefined, {
      enabled: !!emails?.some(({ reason }) => reason === 'dayLimit'),
    }),
  );
  const why = ({ reason, scheduledAt }: Email) =>
    reason === 'dayLimit' && usage && sameLimitDay(scheduledAt)
      ? m['outbox.usedToday']({ count: usage.dailyLimit })
      : heldText(reason);
  const [changing, setChanging] = useState<Email | null>(null);
  const options = {
    onSettled: refresh,
    onError: (error: unknown) => void toast.error(errorText(error)),
  };
  const send = useMutation(trpc.sending.sendScheduled.mutationOptions(options));
  const reschedule = useMutation(trpc.sending.reschedule.mutationOptions(options));
  const cancel = useMutation(trpc.sending.cancel.mutationOptions(options));
  const busy = send.isPending || reschedule.isPending || cancel.isPending;

  const sendNow = ({ id }: Email) =>
    send.mutate(
      { id },
      {
        onSuccess: (status) => {
          if (status?.state === 'sent') toast.success(m['outbox.sent'](), leftOutNotice(status));
          else if (status?.state === 'failed' || status?.state === 'unconfirmed')
            toast.error(heldText(status.reason));
        },
      },
    );
  const stop = ({ id, state, reason }: Email) =>
    cancel.mutate(
      { id },
      {
        onSuccess: ({ stopped, draftId }) => {
          if (!stopped) return toast(m['outbox.tooLateSending']());
          if (reason === 'mailMissing') return;
          // Kept by the provider, which has no draft of it.
          if (!state) return toast(m['outbox.canceled']());
          return toast(m['outbox.movedToDrafts'](), {
            action: { label: m['outbox.open'](), onClick: () => void openDraft(draftId) },
          });
        },
      },
    );

  const button = (label: string, onClick: () => void, className = subtleButton) => (
    <Button variant="ghost" className={className} disabled={busy} onClick={onClick}>
      {label}
    </Button>
  );
  const actions = (email: Email) => {
    const change = button(m['sending.changeTime'](), () => setChanging(email));
    if (email.state === 'sending') return null;
    if (email.state === 'unconfirmed')
      return (
        <>
          <Button asChild variant="ghost" className={subtleButton}>
            <Link to="/mail/sent">{m['outbox.checkSent']()}</Link>
          </Button>
          {button(m['outbox.sendAgain'](), () => sendNow(email))}
          {button(m['outbox.moveToDrafts'](), () => stop(email), ghostButton)}
        </>
      );
    if (email.reason === 'mailMissing')
      return button(m['outbox.remove'](), () => stop(email), ghostButton);
    // At any time it would be refused again; as a draft it can go out from another address.
    if (email.reason === 'addressNotFound')
      return button(m['outbox.moveToDrafts'](), () => stop(email));
    return (
      <>
        {email.state === 'held' && button(m['sending.sendNow'](), () => sendNow(email))}
        {change}
        {button(m['sending.cancelSend'](), () => stop(email), ghostButton)}
      </>
    );
  };

  return (
    <div className="flex h-full flex-col">
      <header className="flex h-14 shrink-0 items-center gap-2 border-b px-3 md:px-5">
        <SidebarToggle className="md:hidden" />
        <h1 className="text-base font-semibold">{m['sending.scheduled']()}</h1>
        {!!emails?.length && <span className="text-muted-foreground">{emails.length}</span>}
      </header>
      {isError && (
        <div className="p-5">
          <LoadFailed error={error} onRetry={refetch} />
        </div>
      )}
      {maxDays === undefined && (
        <p className="text-muted-foreground p-5 text-sm">{m['sending.noSchedule']()}</p>
      )}
      {isSuccess && !emails.length && (
        <div className="flex flex-1 flex-col items-center justify-center gap-1.5 p-5 text-center">
          <Clock className="text-muted-foreground mb-1 size-5" />
          <p className="text-sm font-medium">{m['outbox.nothing']()}</p>
          <p className="text-muted-foreground text-[13px]">{m['outbox.nothingHint']()}</p>
        </div>
      )}
      {!!emails?.length && (
        <ul className="divide-hairline min-h-0 flex-1 divide-y overflow-y-auto">
          {emails.map((email) => {
            const settle = email.state === 'failed' || email.state === 'unconfirmed';
            const time = sendTime(email.scheduledAt);
            const to = email.to.map((each) => nameOf(each) ?? each).join(', ');
            return (
              <li key={email.id} className="flex gap-3 px-3 py-4 md:px-5">
                <ContactAvatar name={nameOf(email.to[0]) ?? ''} email={email.to[0] ?? ''} />
                <div className="min-w-0 flex-1 space-y-1 text-sm">
                  <div className="flex flex-col gap-1 md:flex-row md:justify-between md:gap-4">
                    <p className="truncate font-semibold" title={email.to.join(', ')}>
                      {to}
                    </p>
                    <p className="order-last shrink-0 font-medium first-letter:uppercase md:order-none">
                      {settle ? m['outbox.wasDue']({ time }) : time}
                    </p>
                    <p className="truncate md:hidden">{email.subject}</p>
                  </div>
                  <p className="hidden truncate md:block">{email.subject}</p>
                  {settle && <p className="text-destructive text-[13px]">{why(email)}</p>}
                  <div className="flex flex-wrap gap-2 pt-1.5">{actions(email)}</div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <Dialog open={!!changing} onOpenChange={(open) => !open && setChanging(null)}>
        <DialogContent
          showOverlay
          aria-describedby={undefined}
          className="w-[calc(100vw-32px)] rounded-2xl p-4 sm:max-w-[360px]"
        >
          <DialogTitle className="px-2 text-[15px]">{m['outbox.pick']()}</DialogTitle>
          {changing && (
            <PickTime
              // One whose time has passed starts from the next suggestion.
              initial={
                Date.parse(changing.scheduledAt) > Date.now() ? changing.scheduledAt : undefined
              }
              maxDays={maxDays ?? 0}
              disabled={reschedule.isPending}
              onBack={() => setChanging(null)}
              onPick={(at) =>
                reschedule.mutate(
                  { id: changing.id, at },
                  {
                    onSuccess: () => {
                      setChanging(null);
                      toast(goesOut(at));
                    },
                  },
                )
              }
            />
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
