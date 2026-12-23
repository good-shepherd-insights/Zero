import { SidebarToggle } from '@/components/ui/sidebar-toggle';
import { useMutation, useQuery } from '@tanstack/react-query';
import { sentNowText } from '@/lib/outreach/status-text';
import { limitText, when } from '@/lib/outreach/rules';
import { useSendingCapabilities } from './sending-nav';
import { useHeldSends } from '@/hooks/use-held-sends';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { toast } from 'sonner';

/** Waiting to send: mail held back by sending hours, pace or today's limit. */
export function SendingFolder() {
  const trpc = useTRPC();
  const { refresh } = useHeldSends();
  const sending = useSendingCapabilities();
  const held = useQuery(trpc.sending.held.queryOptions(undefined, { enabled: !!sending?.queue }));
  const { data: rules } = useQuery(
    trpc.sending.rules.queryOptions(undefined, {
      enabled: !!(sending?.sendingHours || sending?.rateLimits),
    }),
  );
  const options = {
    onSettled: refresh,
    onError: (error: unknown) => void toast.error(errorText(error)),
  };
  const sendNow = useMutation(
    trpc.sending.sendNow.mutationOptions({
      ...options,
      onSuccess: (answers) => {
        const { is, text } = sentNowText(answers);
        toast[is](text);
      },
    }),
  );
  const cancel = useMutation(trpc.sending.cancel.mutationOptions(options));
  const busy = sendNow.isPending || cancel.isPending;

  if (!sending?.queue)
    return (
      <div className="p-4 text-sm">
        <SidebarToggle className="md:hidden" />
        <p className="text-muted-foreground p-2">{m['sending.noQueue']()}</p>
      </div>
    );

  const hours = rules?.some((rule) => rule.kind === 'hours' && rule.enabled);
  const reason = (heldBy: NonNullable<typeof held.data>[number]['heldBy']) => {
    if (!heldBy) return null;
    if (heldBy.kind === 'day') return m['sending.reasonDay']();
    if (heldBy.kind === 'hours') return m['sending.reasonHours']();
    const rule = rules?.find((r) => r.id === heldBy.ruleId);
    return rule?.kind === 'limit'
      ? m['sending.reasonRule']({ rule: limitText(rule) })
      : m['sending.reasonPace']();
  };
  const rows = (held.data ?? []).map((item) => ({
    id: item.id,
    to: item.to.join(', '),
    subject: item.subject,
    time: item.estimatedSendAt ? m['sending.about']({ time: when(item.estimatedSendAt) }) : null,
    reason: reason(item.heldBy),
    at: item.estimatedSendAt,
    partly: item.partly,
    // Sent now, it would only wait for the same limit again.
    byDay: item.heldBy?.kind === 'day',
  }));
  const sendable = rows.filter((row) => !row.byDay).map((row) => row.id);
  const stop = ({ id, partly }: (typeof rows)[number]) =>
    cancel.mutate(
      { id },
      {
        onSuccess: ({ stopped, draftId }) => {
          if (!stopped) return toast(m['outbox.tooLateSending']());
          // Kept by the provider, which has no draft of it.
          if (!draftId) return toast(m['outbox.canceled']());
          return toast((partly ? m['outbox.movedRest'] : m['outbox.movedToDrafts'])());
        },
      },
    );
  const next = rows
    .map((row) => row.at)
    .filter((at): at is string => !!at)
    .sort()[0];

  return (
    <div className="flex h-full flex-col text-sm">
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <SidebarToggle className="md:hidden" />
          <h1 className="font-medium">
            {m['sending.waiting']()}{' '}
            <span className="text-muted-foreground">{rows.length || ''}</span>
          </h1>
        </div>
        {sendable.length > 0 && (
          <Button
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() => sendNow.mutate({ ids: sendable.slice(0, 500) })}
          >
            {m['sending.sendAllNow']()}
          </Button>
        )}
      </div>
      {rows.length > 0 && (
        <p className="text-muted-foreground border-b px-4 py-2.5 text-[13px]">
          {sendable.length < rows.length
            ? m['sending.heldByLimits']()
            : hours
              ? m['sending.heldByHoursAndPace']()
              : m['sending.heldByPace']()}
          {next && ` ${m['sending.nextOut']({ time: when(next) })}`} {m['sending.estimates']()}
        </p>
      )}
      {held.isError && <p className="text-destructive p-4">{errorText(held.error)}</p>}
      {held.isSuccess && rows.length === 0 && (
        <p className="text-muted-foreground p-6">{m['sending.nothingWaiting']()}</p>
      )}
      <ul className="flex-1 overflow-y-auto p-2">
        {rows.map((row) => (
          <li key={row.id} className="hover:bg-muted/50 flex gap-3 rounded-lg px-3 py-2.5">
            <span className="bg-muted flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs uppercase">
              {row.to.charAt(0)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex justify-between gap-2">
                <span className="truncate">{row.to}</span>
                {row.time && (
                  <span className="text-muted-foreground shrink-0 text-xs">{row.time}</span>
                )}
              </div>
              <div className="truncate">{row.subject}</div>
              <div className="mt-1.5 flex flex-col items-start gap-1 md:flex-row md:items-center md:gap-2">
                {row.reason && (
                  <span className="bg-muted text-muted-foreground rounded-md px-1.5 py-0.5 text-[11px]">
                    {row.reason}
                  </span>
                )}
                <div className="flex items-center gap-2 max-md:-ml-2">
                  {!row.byDay && (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => sendNow.mutate({ ids: [row.id] })}
                    >
                      {m['sending.sendNow']()}
                    </Button>
                  )}
                  <Button size="xs" variant="ghost" disabled={busy} onClick={() => stop(row)}>
                    {m['sending.cancelSend']()}
                  </Button>
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
