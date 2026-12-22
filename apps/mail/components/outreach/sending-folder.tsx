import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { limitText, scheduleBounds, when } from '@/lib/outreach/rules';
import { fromDisplayTime, toDisplayTime } from '@/lib/timezones';
import { useSendingCapabilities } from './sending-nav';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { useState } from 'react';
import { act } from './act';

/** Waiting to send (held by hours or pace) or Scheduled: rows of mail that hasn't gone yet. */
export function SendingFolder({ view }: { view: 'waiting' | 'scheduled' }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const sending = useSendingCapabilities();
  const waiting = view === 'waiting';
  const held = useQuery(
    trpc.sending.held.queryOptions(undefined, { enabled: waiting && !!sending?.queue }),
  );
  const scheduled = useQuery(
    trpc.sending.scheduled.queryOptions(undefined, { enabled: !waiting && !!sending?.schedule }),
  );
  const { data: rules } = useQuery(
    trpc.sending.rules.queryOptions(undefined, {
      enabled: waiting && !!(sending?.sendingHours || sending?.rateLimits),
    }),
  );
  const refresh = () =>
    queryClient.invalidateQueries({
      queryKey: (waiting ? trpc.sending.held : trpc.sending.scheduled).queryKey(),
    });
  const sendNow = useMutation(trpc.sending.sendNow.mutationOptions({ onSettled: refresh }));
  const reschedule = useMutation(trpc.sending.reschedule.mutationOptions({ onSettled: refresh }));
  const cancel = useMutation(trpc.sending.cancel.mutationOptions({ onSettled: refresh }));
  const [editing, setEditing] = useState<{ id: string; at: string } | null>(null);

  if (!sending || (waiting ? !sending.queue : !sending.schedule))
    return (
      <p className="text-muted-foreground p-6 text-sm">
        {waiting ? m['sending.noQueue']() : m['sending.noSchedule']()}
      </p>
    );

  const query = waiting ? held : scheduled;
  const hours = rules?.find((rule) => rule.kind === 'hours');
  const reason = (heldBy: { kind: 'hours' | 'limit'; ruleId: string } | null) => {
    if (!heldBy) return null;
    if (heldBy.kind === 'hours') return m['sending.reasonHours']();
    const rule = rules?.find((r) => r.id === heldBy.ruleId);
    return rule?.kind === 'limit'
      ? m['sending.reasonRule']({ rule: limitText(rule) })
      : m['sending.reasonPace']();
  };
  const rows = waiting
    ? (held.data ?? []).map((item) => ({
        id: item.id,
        to: item.to.join(', '),
        subject: item.subject,
        time: item.estimatedSendAt
          ? m['sending.about']({ time: when(item.estimatedSendAt) })
          : null,
        reason: reason(item.heldBy),
        at: item.estimatedSendAt,
      }))
    : (scheduled.data ?? []).map((item) => ({
        id: item.id,
        to: item.to.join(', '),
        subject: item.subject,
        time: when(item.scheduledAt),
        reason: null,
        at: item.scheduledAt,
      }));
  const next = rows
    .map((row) => row.at)
    .filter((at): at is string => !!at)
    .sort()[0];

  return (
    <div className="flex h-full flex-col text-sm">
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
        <h1 className="font-medium">
          {waiting ? m['sending.waiting']() : m['sending.scheduled']()}{' '}
          <span className="text-muted-foreground">{rows.length || ''}</span>
        </h1>
        {waiting && rows.length > 0 && (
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
      {waiting && rows.length > 0 && (
        <p className="text-muted-foreground border-b px-4 py-2.5 text-[13px]">
          {hours ? m['sending.heldByHoursAndPace']() : m['sending.heldByPace']()}
          {next && ` ${m['sending.nextOut']({ time: when(next) })}`} {m['sending.estimates']()}
        </p>
      )}
      {query.isError && <p className="text-destructive p-4">{errorText(query.error)}</p>}
      {query.isSuccess && rows.length === 0 && (
        <p className="text-muted-foreground p-6">
          {waiting ? m['sending.nothingWaiting']() : m['sending.nothingScheduled']()}
        </p>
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
                {waiting ? (
                  <Button
                    size="xs"
                    variant="ghost"
                    onClick={() => act(sendNow.mutateAsync({ ids: [row.id] }), m['sending.sent']())}
                  >
                    {m['sending.sendNow']()}
                  </Button>
                ) : editing?.id === row.id ? (
                  <form
                    className="flex items-center gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void act(
                        reschedule.mutateAsync({
                          id: row.id,
                          at: fromDisplayTime(editing.at).toISOString(),
                        }),
                        m['sending.timeChanged'](),
                      ).then(() => setEditing(null));
                    }}
                  >
                    <Input
                      type="datetime-local"
                      aria-label={m['sending.newSendTime']()}
                      className="h-7 w-auto"
                      value={editing.at}
                      {...scheduleBounds(sending.schedule?.maxDays ?? 0)}
                      onChange={(event) => setEditing({ id: row.id, at: event.target.value })}
                    />
                    <Button size="xs" type="submit" disabled={reschedule.isPending}>
                      {m['sending.save']()}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      type="button"
                      onClick={() => setEditing(null)}
                    >
                      {m['sending.back']()}
                    </Button>
                  </form>
                ) : (
                  <>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        setEditing({
                          id: row.id,
                          at: toDisplayTime(row.at ?? Date.now()),
                        })
                      }
                    >
                      {m['sending.changeTime']()}
                    </Button>
                    <Button
                      size="xs"
                      variant="ghost"
                      onClick={() =>
                        act(cancel.mutateAsync({ id: row.id }), m['sending.canceled']())
                      }
                    >
                      {m['sending.cancelSend']()}
                    </Button>
                  </>
                )}
              </div>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}
