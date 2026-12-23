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
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import { TimezoneSelect } from '@/components/settings/timezone-select';
import { SettingsCard } from '@/components/settings/settings-card';
import { useActiveConnection } from '@/hooks/use-connections';
import { useTRPC } from '@/providers/query-provider';
import { Checkbox } from '@/components/ui/checkbox';
import type { AppRouter } from '@zero/server/trpc';
import { displayTimezone } from '@/lib/timezones';
import { formatPrice } from '@/lib/format-price';
import { SectionFailed } from './section-failed';
import { PostalAddress } from './postal-address';
import { formatDateTime } from '@/lib/timezones';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { SendingUsage } from './sending-usage';
import { Input } from '@/components/ui/input';
import { planName } from '@/lib/catalog-text';
import { brand } from '@zero/server/brand';
import { m } from '@/paraglide/messages';
import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { act } from './act';

type Rule = inferRouterOutputs<AppRouter>['sending']['rules'][number];
type Hours = Extract<Rule, { kind: 'hours' }>;
type Limit = Extract<Rule, { kind: 'limit' }>;
type RuleInput = inferRouterInputs<AppRouter>['sending']['saveRule'];

const JITTER = 15;
/** What switching sending hours on for the first time saves. */
const newHours = (): RuleInput => ({
  kind: 'hours',
  timezone: displayTimezone(),
  windows: [{ days: [0, 1, 2, 3, 4], startMinute: 9 * 60, endMinute: 17 * 60 }],
  jitterMinutes: JITTER,
});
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
  const switchHours = useMutation(trpc.sending.switchHours.mutationOptions({ onSettled }));
  const remove = useMutation(trpc.sending.deleteRule.mutationOptions({ onSettled }));

  if (!active) return null;
  if (!sending)
    return (
      <SettingsCard title={m['sending.title']()}>
        <SettingsEmpty>{m['sending.noSettings']()}</SettingsEmpty>
      </SettingsCard>
    );

  const hours = rules.data?.find((rule) => rule.kind === 'hours');
  // Rules that couldn't be read again may be old: saving hours over them could add a second set.
  const busy = save.isPending || switchHours.isPending || remove.isPending || rules.isError;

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
        <SettingsGroup>
          <SettingsRow title={m['sending.hoursTitle']()} description={hoursText(hours)}>
            <Switch
              aria-label={m['sending.hoursTitle']()}
              checked={
                switchHours.isPending
                  ? switchHours.variables.enabled
                  : !!hours?.enabled || (save.isPending && save.variables.kind === 'hours')
              }
              disabled={rules.isError}
              // Not `disabled` while it saves: that would lose the keyboard focus.
              aria-disabled={busy}
              onCheckedChange={(enabled) =>
                !busy &&
                (hours
                  ? act(switchHours.mutateAsync({ id: hours.id, enabled }))
                  : act(save.mutateAsync(newHours()), m['sending.hoursSaved']()))
              }
            />
          </SettingsRow>
          {hours?.enabled && hours.windows.length === 1 && (
            <HoursForm
              key={hours.id}
              current={hours}
              busy={busy}
              onSave={(rule) => act(save.mutateAsync(rule), m['sending.hoursSaved']())}
            />
          )}
        </SettingsGroup>
      )}

      {sending.rateLimits && rules.data && (
        <Pace
          key={active.id}
          limits={rules.data.filter((rule) => rule.kind === 'limit')}
          scopes={sending.rateLimits.scopes}
          queue={sending.queue}
          busy={busy}
          save={save.mutateAsync}
          remove={remove.mutateAsync}
        />
      )}

      {optOuts.isLoadingError && (
        <SectionFailed title={m['sending.optOutsTitle']()} query={optOuts} />
      )}
      {sending.suppressions && optOuts.data && <OptOuts list={optOuts.data} />}
    </SettingsCard>
  );
}

/** Hours made elsewhere with several windows are only shown: saving here would drop the others. */
const hoursText = (hours?: Hours) => {
  if (!hours) return m['sending.hoursNone']();
  const [first, ...others] = hours.windows;
  if (others.length)
    return m['sending.hoursMany']({ count: hours.windows.length, brand: brand.name });
  return (
    hours.enabled &&
    first &&
    m['sending.hoursSet']({ start: clock(first.startMinute), end: clock(first.endMinute) })
  );
};

/** One weekly window: the days and the hours mail may go out. */
function HoursForm({
  current,
  busy,
  onSave,
}: {
  current: Hours;
  busy: boolean;
  onSave: (rule: RuleInput) => void;
}) {
  const [first] = current.windows;
  const [days, setDays] = useState(first.days);
  const [start, setStart] = useState(hhmm(first.startMinute));
  const [end, setEnd] = useState(hhmm(first.endMinute));
  const [timezone, setTimezone] = useState(current.timezone);
  const [jitter, setJitter] = useState(current.jitterMinutes > 0);
  const valid = days.length > 0 && minutes(start) < minutes(end);

  return (
    <form
      className="space-y-3 px-4 py-3 text-[13px]"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        onSave({
          id: current.id,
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
  );
}

/** The pace limits. One at a time opens in the form, in its own place, or a new one on top. */
function Pace({
  limits,
  scopes,
  queue,
  busy,
  save,
  remove,
}: {
  limits: Limit[];
  scopes: Scope[];
  queue: boolean;
  busy: boolean;
  save: (rule: RuleInput) => Promise<unknown>;
  remove: (rule: { id: string }) => Promise<unknown>;
}) {
  const [open, setOpen] = useState<string | null>(null);
  // The button that opened the form has the focus again once the form closes.
  const [opened, setOpened] = useState<string | null>(null);
  const show = (id: string) => {
    setOpen(id);
    setOpened(id);
  };
  /** Another limit may have been opened since. */
  const close = (id: string) => setOpen((now) => (now === id ? null : now));
  const add = useRef<HTMLButtonElement>(null);
  const removeLimit = (rule: Limit) =>
    act(
      remove({ id: rule.id }).then(() => {
        close(rule.id);
        // Its row is gone, and the focus with it.
        add.current?.focus();
      }),
      m['sending.limitRemoved'](),
    );

  return (
    <SettingsGroup>
      <SettingsRow
        title={m['sending.paceTitle']()}
        description={queue ? m['sending.paceQueue']() : m['sending.paceNoQueue']()}
      >
        {open !== 'new' && (
          <Button
            ref={add}
            variant="ghost"
            className={subtleButton}
            autoFocus={opened === 'new'}
            onClick={() => show('new')}
          >
            {m['sending.addLimit']()}
          </Button>
        )}
      </SettingsRow>
      {open === 'new' && (
        <LimitForm
          scopes={scopes}
          busy={busy}
          onSave={(rule) =>
            act(
              save(rule).then(() => close('new')),
              m['sending.limitAdded'](),
            )
          }
          onCancel={() => close('new')}
        />
      )}
      {limits.map((rule) => {
        const text = limitText(rule);
        if (open === rule.id)
          return (
            <LimitForm
              key={rule.id}
              current={rule}
              scopes={scopes}
              busy={busy}
              onSave={(changed) => act(save(changed).then(() => close(rule.id)))}
              onCancel={() => close(rule.id)}
              onRemove={() => removeLimit(rule)}
            />
          );
        // A limit made elsewhere can have a period or scope the form doesn't offer.
        const editable =
          scopes.includes(rule.scope) && PERIODS.some((p) => p.seconds === rule.perSeconds);
        return (
          <SettingsRow
            key={rule.id}
            title={text}
            description={
              rule.reach === 'business' ? m['sending.forBusiness']() : m['sending.forMailbox']()
            }
          >
            <Button
              variant="ghost"
              className={ghostButton}
              disabled={!editable && busy}
              autoFocus={opened === rule.id}
              aria-label={(editable ? m['sending.editRule'] : m['sending.removeRule'])({
                rule: text,
              })}
              onClick={() => (editable ? show(rule.id) : removeLimit(rule))}
            >
              {editable ? m['common.actions.edit']() : m['sending.remove']()}
            </Button>
          </SettingsRow>
        );
      })}
    </SettingsGroup>
  );
}

/** A pace limit, new or changed: how many, per what period, counted how. */
function LimitForm({
  current,
  scopes,
  busy,
  onSave,
  onCancel,
  onRemove,
}: {
  current?: Limit;
  scopes: Scope[];
  busy: boolean;
  onSave: (rule: RuleInput) => void;
  onCancel: () => void;
  onRemove?: () => void;
}) {
  const [amount, setAmount] = useState(current?.amount ?? 20);
  const [perSeconds, setPerSeconds] = useState(current?.perSeconds ?? 3600);
  const [scope, setScope] = useState<Scope>(
    current?.scope ?? (scopes.includes('from_address') ? 'from_address' : (scopes[0] ?? 'rule')),
  );
  const select = cn(selectTrigger, 'w-auto gap-2 md:w-auto');
  return (
    <form
      className="flex flex-wrap items-center gap-2 px-4 py-3 text-[13px]"
      onSubmit={(event) => {
        event.preventDefault();
        onSave({ id: current?.id, kind: 'limit', amount, perSeconds, scope });
      }}
    >
      <Input
        type="number"
        min={1}
        autoFocus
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
      <div className="ml-auto flex items-center gap-2">
        {onRemove && (
          <Button
            type="button"
            variant="ghost"
            className={ghostButton}
            disabled={busy}
            onClick={onRemove}
          >
            {m['sending.remove']()}
          </Button>
        )}
        <Button type="button" variant="ghost" className={ghostButton} onClick={onCancel}>
          {m['common.actions.cancel']()}
        </Button>
        <Button type="submit" className={primaryButton} disabled={busy}>
          {m['common.actions.save']()}
        </Button>
      </div>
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
