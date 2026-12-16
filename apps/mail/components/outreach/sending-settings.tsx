import {
  SettingsEmpty,
  SettingsGroup,
  SettingsRow,
  field,
  ghostButton,
  primaryButton,
  subtleButton,
} from '@/components/settings/settings-ui';
import { clock, DAYS, paceAmount, PERIODS, SCOPES, type Scope } from '@/lib/outreach/rules';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SettingsCard } from '@/components/settings/settings-card';
import { useActiveConnection } from '@/hooks/use-connections';
import { UsageMeter } from '@/components/usage/usage-meter';
import { useTRPC } from '@/providers/query-provider';
import { Checkbox } from '@/components/ui/checkbox';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

const JITTER = 15;
const minutes = (value: string) => {
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const hhmm = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : 'Something went wrong';

/**
 * Settings › Sending for a mailbox whose provider declares outreach sending: plan usage, sending
 * hours, pace limits and opt-outs, each shown only when its capability is declared.
 */
export function SendingSettings() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: active } = useActiveConnection();
  const sending = active?.capabilities?.sending;
  const editsRules = !!(sending?.sendingHours || sending?.rateLimits);
  const { data: usage } = useQuery(
    trpc.mail.sendingStatus.queryOptions(undefined, { enabled: !!sending }),
  );
  const rules = useQuery(trpc.sending.rules.queryOptions(undefined, { enabled: editsRules }));
  const { data: optOuts } = useQuery(
    trpc.sending.optOuts.queryOptions(undefined, { enabled: !!sending?.suppressions }),
  );
  const onSettled = () =>
    queryClient.invalidateQueries({ queryKey: trpc.sending.rules.queryKey() });
  const save = useMutation(trpc.sending.saveRule.mutationOptions({ onSettled }));
  const remove = useMutation(trpc.sending.deleteRule.mutationOptions({ onSettled }));

  if (!active) return null;
  if (!sending)
    return (
      <SettingsCard title="Sending">
        <SettingsEmpty>This mailbox has no sending settings.</SettingsEmpty>
      </SettingsCard>
    );

  const act = (work: Promise<unknown>, done: string) =>
    work.then(() => toast.success(done)).catch((error) => toast.error(errorText(error)));
  const hours = rules.data?.find((rule) => rule.kind === 'hours');
  const limits = (rules.data ?? []).filter((rule) => rule.kind === 'limit');
  const month = new Date().toLocaleDateString(undefined, { month: 'long' });

  return (
    <SettingsCard
      title="Sending"
      description={`For ${active.email}${usage?.plan ? ` on the ${usage.plan.name} plan` : ''}.`}
    >
      {usage?.active && (
        <SettingsGroup>
          <div className="space-y-4 px-4 py-3 text-[13px]">
            <p className="font-medium">
              {usage.plan.name} plan
              {usage.plan.price.amount > 0 &&
                ` · ${usage.plan.price.amount.toLocaleString(undefined, { style: 'currency', currency: usage.plan.price.currency })} a month`}
            </p>
            <UsageMeter
              label={`Emails, ${month}`}
              aria={`Sent in ${month}`}
              used={usage.sentThisMonth}
              limit={usage.monthlyLimit}
            />
            <UsageMeter
              label="Emails, today"
              aria="Sent today"
              used={usage.sentToday}
              limit={usage.dailyLimit}
            />
          </div>
        </SettingsGroup>
      )}

      {rules.isError && <SettingsEmpty>{errorText(rules.error)}</SettingsEmpty>}

      {sending.sendingHours && rules.isSuccess && (
        <SendingHours
          key={hours?.id ?? 'new'}
          current={hours}
          busy={save.isPending}
          onSave={(rule) =>
            act(save.mutateAsync({ ...rule, id: hours?.id }), 'Sending hours saved')
          }
        />
      )}

      {sending.rateLimits && rules.isSuccess && (
        <SettingsGroup>
          <SettingsRow title="Pace" description="Anything over a limit waits in Waiting to send." />
          {limits.map((rule) => (
            <SettingsRow
              key={rule.id}
              title={`${paceAmount(rule.amount, rule.perSeconds)} ${SCOPES[rule.scope]}`}
              description={
                rule.reach === 'business' ? 'For the whole business' : 'For this mailbox'
              }
            >
              <Button
                variant="ghost"
                className={ghostButton}
                disabled={remove.isPending}
                aria-label={`Remove ${paceAmount(rule.amount, rule.perSeconds)} ${SCOPES[rule.scope]}`}
                onClick={() => act(remove.mutateAsync({ id: rule.id }), 'Limit removed')}
              >
                Remove
              </Button>
            </SettingsRow>
          ))}
          <AddLimit
            scopes={sending.rateLimits.scopes}
            busy={save.isPending}
            onAdd={(rule) => act(save.mutateAsync({ kind: 'limit', ...rule }), 'Limit added')}
          />
        </SettingsGroup>
      )}

      {sending.suppressions && optOuts && <OptOuts list={optOuts} />}
    </SettingsCard>
  );
}

type Hours = {
  timezone: string;
  windows: { days: number[]; startMinute: number; endMinute: number }[];
  jitterMinutes: number;
};

/** One weekly window: the days and the hours mail may go out. */
function SendingHours({
  current,
  busy,
  onSave,
}: {
  current?: Hours;
  busy: boolean;
  onSave: (rule: Hours & { kind: 'hours' }) => void;
}) {
  const first = current?.windows[0];
  // shortcut: edits one window; rules made elsewhere with several keep only the first here.
  const [days, setDays] = useState(first?.days ?? [0, 1, 2, 3, 4]);
  const [start, setStart] = useState(hhmm(first?.startMinute ?? 540));
  const [end, setEnd] = useState(hhmm(first?.endMinute ?? 1020));
  const [timezone, setTimezone] = useState(
    current?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
  );
  const [jitter, setJitter] = useState((current?.jitterMinutes ?? JITTER) > 0);
  const valid = days.length > 0 && minutes(start) < minutes(end);

  return (
    <SettingsGroup>
      <SettingsRow
        title="Sending hours"
        description={
          current
            ? `Mail written outside ${clock(minutes(start))} to ${clock(minutes(end))} waits and goes out when they open.`
            : 'No sending hours yet: mail goes out whenever it is sent.'
        }
      />
      <form
        className="space-y-3 px-4 py-3 text-[13px]"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          onSave({
            kind: 'hours',
            timezone,
            windows: [
              { days: [...days].sort(), startMinute: minutes(start), endMinute: minutes(end) },
            ],
            jitterMinutes: jitter ? JITTER : 0,
          });
        }}
      >
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
          {DAYS.map((day, index) => {
            const on = days.includes(index);
            return (
              <button
                key={day}
                type="button"
                aria-pressed={on}
                onClick={() => setDays(on ? days.filter((d) => d !== index) : [...days, index])}
                className={cn(
                  'h-8 w-9 rounded-lg text-xs',
                  on ? 'bg-[#006FFE]/15 text-[#006FFE]' : 'bg-muted text-muted-foreground',
                )}
              >
                {day}
              </button>
            );
          })}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Input
            type="time"
            aria-label="Start"
            className={cn(field, 'h-8 w-auto')}
            value={start}
            onChange={(e) => setStart(e.target.value)}
          />
          <span className="text-muted-foreground">to</span>
          <Input
            type="time"
            aria-label="End"
            className={cn(field, 'h-8 w-auto')}
            value={end}
            onChange={(e) => setEnd(e.target.value)}
          />
          <Input
            aria-label="Time zone"
            className={cn(field, 'h-8 w-56')}
            value={timezone}
            onChange={(e) => setTimezone(e.target.value)}
          />
        </div>
        <label className="flex items-center gap-2">
          <Checkbox checked={jitter} onCheckedChange={(value) => setJitter(value === true)} />
          Vary the start and end by up to {JITTER} minutes, so sends don't all land on the hour
        </label>
        <div className="flex justify-end">
          <Button type="submit" className={primaryButton} disabled={busy || !valid}>
            Save hours
          </Button>
        </div>
      </form>
    </SettingsGroup>
  );
}

/** A new pace limit: how many, per what period, counted how. */
function AddLimit({
  scopes,
  busy,
  onAdd,
}: {
  scopes: Scope[];
  busy: boolean;
  onAdd: (rule: { amount: number; perSeconds: number; scope: Scope }) => void;
}) {
  const [amount, setAmount] = useState(20);
  const [perSeconds, setPerSeconds] = useState<number>(3600);
  const [scope, setScope] = useState<Scope>(
    scopes.includes('from_address') ? 'from_address' : (scopes[0] ?? 'rule'),
  );
  const select = cn(field, 'h-8 border px-2');
  return (
    <form
      className="flex flex-wrap items-center gap-2 px-4 py-3 text-[13px]"
      onSubmit={(event) => {
        event.preventDefault();
        onAdd({ amount, perSeconds, scope });
      }}
    >
      <Input
        type="number"
        min={1}
        aria-label="How many"
        className={cn(field, 'h-8 w-20')}
        value={amount}
        onChange={(e) => setAmount(Math.max(1, Number(e.target.value)))}
      />
      <select
        aria-label="Per"
        className={select}
        value={perSeconds}
        onChange={(e) => setPerSeconds(Number(e.target.value))}
      >
        {PERIODS.map((period) => (
          <option key={period.seconds} value={period.seconds}>
            {period.word}
          </option>
        ))}
      </select>
      <select
        aria-label="Counted"
        className={select}
        value={scope}
        onChange={(e) => setScope(scopes.find((s) => s === e.target.value) ?? scope)}
      >
        {scopes.map((s) => (
          <option key={s} value={s}>
            {SCOPES[s]}
          </option>
        ))}
      </select>
      <Button type="submit" variant="ghost" className={subtleButton} disabled={busy}>
        Add a limit
      </Button>
    </form>
  );
}

function OptOuts({ list }: { list: { address: string; reason: string; createdAt: string }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <SettingsGroup>
      <SettingsRow
        title="Opt-outs"
        description={
          list.length
            ? `${list.length} ${list.length === 1 ? 'address is' : 'addresses are'} skipped automatically: bounces, complaints and people who asked to stop.`
            : 'Nobody has opted out. Bounces, complaints and unsubscribes are skipped automatically.'
        }
      >
        {list.length > 0 && (
          <Button
            variant="ghost"
            className={ghostButton}
            onClick={() => setOpen(!open)}
            aria-expanded={open}
          >
            {open ? 'Hide list' : 'View list'}
          </Button>
        )}
      </SettingsRow>
      {open &&
        list.map((entry) => (
          <SettingsRow
            key={entry.address}
            title={entry.address}
            description={`${entry.reason} · ${new Date(entry.createdAt).toLocaleDateString()}`}
          />
        ))}
    </SettingsGroup>
  );
}
