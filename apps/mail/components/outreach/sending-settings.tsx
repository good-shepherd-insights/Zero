import {
  SettingsEmpty,
  SettingsGroup,
  SettingsRow,
  field,
  ghostButton,
  primaryButton,
  selectTrigger,
  subtleButton,
} from '@/components/settings/settings-ui';
import {
  clock,
  days as dayNames,
  limitText,
  PERIODS,
  scopeText,
  type Scope,
} from '@/lib/outreach/rules';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TimezoneSelect } from '@/components/settings/timezone-select';
import { SettingsCard } from '@/components/settings/settings-card';
import type { SendingWindow } from '@zero/server/sending-hours';
import { useActiveConnection } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { Checkbox } from '@/components/ui/checkbox';
import { displayTimezone } from '@/lib/timezones';
import { formatPrice } from '@/lib/format-price';
import { SectionFailed } from './section-failed';
import { PostalAddress } from './postal-address';
import { formatDateTime } from '@/lib/timezones';
import { Button } from '@/components/ui/button';
import { SendingUsage } from './sending-usage';
import { Input } from '@/components/ui/input';
import { planName } from '@/lib/catalog-text';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { act } from './act';

const JITTER = 15;
/** A new sending-hours rule starts at 9:00 to 17:00; a new pace limit at 20 an hour. */
const NEW_RULE = { startMinute: 9 * 60, endMinute: 17 * 60, amount: 20, perSeconds: 3600 };
const minutes = (value: string) => {
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};
const hhmm = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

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
  const optOuts = useQuery(
    trpc.sending.optOuts.queryOptions(undefined, { enabled: !!sending?.suppressions }),
  );
  const onSettled = () =>
    queryClient.invalidateQueries({ queryKey: trpc.sending.rules.queryKey() });
  const save = useMutation(trpc.sending.saveRule.mutationOptions({ onSettled }));
  const remove = useMutation(trpc.sending.deleteRule.mutationOptions({ onSettled }));

  if (!active) return null;
  if (!sending)
    return (
      <SettingsCard title={m['sending.title']()}>
        <SettingsEmpty>{m['sending.noSettings']()}</SettingsEmpty>
      </SettingsCard>
    );

  const hours = rules.data?.find((rule) => rule.kind === 'hours');
  const limits = (rules.data ?? []).filter((rule) => rule.kind === 'limit');
  // Rules that couldn't be read again may be old: saving hours over them could add a second set.
  const locked = save.isPending || rules.isError;

  return (
    <SettingsCard
      title={m['sending.title']()}
      description={
        usage?.plan
          ? m['sending.descriptionPlan']({ email: active.email, plan: planName(usage.plan.id) })
          : m['sending.description']({ email: active.email })
      }
    >
      <PostalAddress key={active.id} />
      {usage?.active && (
        <SettingsGroup>
          <div className="space-y-4 px-4 py-3 text-[13px]">
            <p className="font-medium">
              {usage.plan.price.amount > 0
                ? m['sending.planPrice']({
                    name: planName(usage.plan.id),
                    price: formatPrice(usage.plan.price),
                  })
                : m['sending.plan']({ name: planName(usage.plan.id) })}
            </p>
            <SendingUsage usage={usage} />
          </div>
        </SettingsGroup>
      )}

      {rules.isError && (
        <SectionFailed
          title={[
            sending.sendingHours && m['sending.hoursTitle'](),
            sending.rateLimits && m['sending.paceTitle'](),
          ]
            .filter(Boolean)
            .join(', ')}
          query={rules}
        />
      )}

      {sending.sendingHours && rules.data && (
        <SendingHours
          key={hours?.id ?? 'new'}
          current={hours}
          busy={locked}
          onSave={(rule) =>
            act(save.mutateAsync({ ...rule, id: hours?.id }), m['sending.hoursSaved']())
          }
        />
      )}

      {sending.rateLimits && rules.data && (
        <SettingsGroup>
          <SettingsRow
            title={m['sending.paceTitle']()}
            description={sending.queue ? m['sending.paceQueue']() : m['sending.paceNoQueue']()}
          />
          {limits.map((rule) => (
            <SettingsRow
              key={rule.id}
              title={limitText(rule)}
              description={
                rule.reach === 'business' ? m['sending.forBusiness']() : m['sending.forMailbox']()
              }
            >
              <Button
                variant="ghost"
                className={ghostButton}
                disabled={remove.isPending || rules.isError}
                aria-label={m['sending.removeRule']({ rule: limitText(rule) })}
                onClick={() =>
                  act(remove.mutateAsync({ id: rule.id }), m['sending.limitRemoved']())
                }
              >
                {m['sending.remove']()}
              </Button>
            </SettingsRow>
          ))}
          <AddLimit
            scopes={sending.rateLimits.scopes}
            busy={locked}
            onAdd={(rule) =>
              act(save.mutateAsync({ kind: 'limit', ...rule }), m['sending.limitAdded']())
            }
          />
        </SettingsGroup>
      )}

      {optOuts.isLoadingError && (
        <SectionFailed title={m['sending.optOutsTitle']()} query={optOuts} />
      )}
      {sending.suppressions && optOuts.data && <OptOuts list={optOuts.data} />}
    </SettingsCard>
  );
}

type Hours = { timezone: string; windows: SendingWindow[]; jitterMinutes: number };

/**
 * One weekly window: the days and the hours mail may go out. Hours made elsewhere with several
 * windows are shown read-only, so saving here never drops the others.
 */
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
  const many = (current?.windows.length ?? 0) > 1;
  const [days, setDays] = useState(first?.days ?? [0, 1, 2, 3, 4]);
  const [start, setStart] = useState(hhmm(first?.startMinute ?? NEW_RULE.startMinute));
  const [end, setEnd] = useState(hhmm(first?.endMinute ?? NEW_RULE.endMinute));
  const [timezone, setTimezone] = useState(current?.timezone ?? displayTimezone());
  const [jitter, setJitter] = useState((current?.jitterMinutes ?? JITTER) > 0);
  const valid = days.length > 0 && minutes(start) < minutes(end);

  return (
    <SettingsGroup>
      <SettingsRow
        title={m['sending.hoursTitle']()}
        description={
          many
            ? m['sending.hoursMany']({ count: current?.windows.length ?? 0, brand: brand.name })
            : current
              ? m['sending.hoursSet']({ start: clock(minutes(start)), end: clock(minutes(end)) })
              : m['sending.hoursNone']()
        }
      />
      {!many && (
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
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={m['sending.days']()}>
            {dayNames().map((day, index) => {
              const on = days.includes(index);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={on}
                  onClick={() => setDays(on ? days.filter((d) => d !== index) : [...days, index])}
                  className={cn(
                    'h-8 min-w-9 rounded-lg px-2 text-xs',
                    on ? 'bg-primary/15 text-primary' : 'bg-muted text-muted-foreground',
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
              aria-label={m['sending.start']()}
              className={cn(field, 'h-8 w-auto')}
              value={start}
              onChange={(e) => setStart(e.target.value)}
            />
            <span className="text-muted-foreground">{m['sending.until']()}</span>
            <Input
              type="time"
              aria-label={m['sending.end']()}
              className={cn(field, 'h-8 w-auto')}
              value={end}
              onChange={(e) => setEnd(e.target.value)}
            />
            <TimezoneSelect
              aria-label={m['sending.timezone']()}
              value={timezone}
              onChange={setTimezone}
            />
          </div>
          <label className="flex items-center gap-2">
            <Checkbox checked={jitter} onCheckedChange={(value) => setJitter(value === true)} />
            {m['sending.jitter']({ minutes: JITTER })}
          </label>
          <div className="flex justify-end">
            <Button type="submit" className={primaryButton} disabled={busy || !valid}>
              {m['sending.saveHours']()}
            </Button>
          </div>
        </form>
      )}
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
  const [amount, setAmount] = useState(NEW_RULE.amount);
  const [perSeconds, setPerSeconds] = useState<number>(NEW_RULE.perSeconds);
  const [scope, setScope] = useState<Scope>(
    scopes.includes('from_address') ? 'from_address' : (scopes[0] ?? 'rule'),
  );
  const select = cn(selectTrigger, 'w-auto gap-2 md:w-auto');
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
        aria-label={m['sending.howMany']()}
        className={cn(field, 'h-8 w-20')}
        value={amount}
        onChange={(e) => setAmount(Math.max(1, Number(e.target.value)))}
      />
      <Select
        value={String(perSeconds)}
        onValueChange={(seconds) => setPerSeconds(Number(seconds))}
      >
        <SelectTrigger aria-label={m['sending.per']()} className={select}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {PERIODS.map((period) => (
            <SelectItem key={period.seconds} value={String(period.seconds)} className="text-[13px]">
              {period.word()}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Select
        value={scope}
        onValueChange={(value) => setScope(scopes.find((s) => s === value) ?? scope)}
      >
        <SelectTrigger aria-label={m['sending.counted']()} className={select}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {scopes.map((s) => (
            <SelectItem key={s} value={s} className="text-[13px]">
              {scopeText(s)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Button type="submit" variant="ghost" className={subtleButton} disabled={busy}>
        {m['sending.addLimit']()}
      </Button>
    </form>
  );
}

function OptOuts({ list }: { list: { address: string; reason: string; createdAt: string }[] }) {
  const [open, setOpen] = useState(false);
  return (
    <SettingsGroup>
      <SettingsRow
        title={m['sending.optOutsTitle']()}
        description={
          list.length
            ? m['sending.optOutsSome']({ count: list.length })
            : m['sending.optOutsNone']()
        }
      >
        {list.length > 0 && (
          <Button
            variant="ghost"
            className={ghostButton}
            onClick={() => setOpen(!open)}
            aria-expanded={open}
          >
            {open ? m['sending.hideList']() : m['sending.viewList']()}
          </Button>
        )}
      </SettingsRow>
      {open &&
        list.map((entry) => (
          <SettingsRow
            key={entry.address}
            title={entry.address}
            description={m['sending.optOutEntry']({
              reason: entry.reason,
              date: formatDateTime(entry.createdAt, { dateStyle: 'short' }),
            })}
          />
        ))}
    </SettingsGroup>
  );
}
