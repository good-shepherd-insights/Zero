import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SidebarToggle } from '@/components/ui/sidebar-toggle';
import { limitText, when } from '@/lib/outreach/rules';
import { useSendingCapabilities } from './sending-nav';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { act } from './act';

/** Waiting to send: mail the provider holds back for sending hours or pace. */
export function SendingFolder() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const sending = useSendingCapabilities();
  const held = useQuery(trpc.sending.held.queryOptions(undefined, { enabled: !!sending?.queue }));
  const { data: rules } = useQuery(
    trpc.sending.rules.queryOptions(undefined, {
      enabled: !!(sending?.sendingHours || sending?.rateLimits),
    }),
  );
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: trpc.sending.held.queryKey(),
    });
  const sendNow = useMutation(trpc.sending.sendNow.mutationOptions({ onSettled: refresh }));

  if (!sending?.queue)
    return (
      <div className="p-4 text-sm">
        <SidebarToggle className="md:hidden" />
        <p className="text-muted-foreground p-2">{m['sending.noQueue']()}</p>
      </div>
    );

  const hours = rules?.find((rule) => rule.kind === 'hours');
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
  }));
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
        {rows.length > 0 && (
          <Button
            size="xs"
            variant="secondary"
            disabled={sendNow.isPending}
            onClick={() =>
              act(
                sendNow.mutateAsync({ ids: rows.map((row) => row.id).slice(0, 500) }),
                m['sending.sent'](),
              )
            }
          >
            {m['sending.sendAllNow']()}
          </Button>
        )}
      </div>
      {rows.length > 0 && (
        <p className="text-muted-foreground border-b px-4 py-2.5 text-[13px]">
          {hours ? m['sending.heldByHoursAndPace']() : m['sending.heldByPace']()}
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
              <div className="mt-1.5 flex flex-wrap items-center gap-2">
                {row.reason && (
                  <span className="bg-muted text-muted-foreground rounded-md px-1.5 py-0.5 text-[11px]">
                    {row.reason}
                  </span>
                )}
                <Button
                  size="xs"
                  variant="ghost"
                  onClick={() => act(sendNow.mutateAsync({ ids: [row.id] }), m['sending.sent']())}
                >
                  {m['sending.sendNow']()}
                </Button>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
