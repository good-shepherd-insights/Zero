import { Drawer, DrawerContent, DrawerTitle, DrawerTrigger } from '@/components/ui/drawer';
import { field, primaryButton, subtleButton } from '@/components/settings/settings-ui';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { displayDay, fromDisplayTime, toDisplayTime } from '@/lib/timezones';
import { fullTime, suggestedTimes, zoneText } from '@/lib/send-times';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { useMediaQuery } from '@/hooks/use-media-query';
import { Calendar } from '@/components/ui/calendar';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { addDays, format } from 'date-fns';
import { m } from '@/paraglide/messages';
import { useId, useState } from 'react';
import { cn } from '@/lib/utils';

/** The arrow beside Send: when else it can go. */
export function SendLater({
  maxDays,
  disabled,
  onPick,
}: {
  maxDays: number;
  disabled?: boolean;
  onPick: (at: string) => void;
}) {
  const isDesktop = useMediaQuery('(min-width: 768px)');
  const [open, setOpen] = useState(false);
  const button = (
    <Button
      size="xs"
      disabled={disabled}
      aria-label={m['outbox.sendLater']()}
      className="border-primary-foreground/30 rounded-l-none border-l px-1.5"
    >
      <ChevronDown className="text-primary-foreground size-3.5" />
    </Button>
  );
  const times = (
    <SendTimes
      maxDays={maxDays}
      onPick={(at) => {
        setOpen(false);
        onPick(at);
      }}
    />
  );
  // Mounted only while open, so the times are worked out afresh.
  if (isDesktop)
    return (
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>{button}</PopoverTrigger>
        <PopoverContent align="start" side="top" className="z-99999 w-[340px] rounded-xl p-2">
          <h2 className="px-2.5 py-2 text-sm font-semibold">{m['outbox.sendLater']()}</h2>
          {times}
        </PopoverContent>
      </Popover>
    );
  return (
    <Drawer open={open} onOpenChange={setOpen} shouldScaleBackground={false}>
      <DrawerTrigger asChild>{button}</DrawerTrigger>
      <DrawerContent
        showOverlay
        aria-describedby={undefined}
        className="bg-panelLight dark:bg-panelDark z-99999 px-2 pb-6 shadow-2xl"
      >
        <DrawerTitle className="px-2.5 py-3 text-base">{m['outbox.sendLater']()}</DrawerTitle>
        {times}
      </DrawerContent>
    </Drawer>
  );
}

function SendTimes({ maxDays, onPick }: { maxDays: number; onPick: (at: string) => void }) {
  const [picking, setPicking] = useState(false);
  if (picking)
    return <PickTime maxDays={maxDays} onBack={() => setPicking(false)} onPick={onPick} />;
  const row =
    'hover:bg-raised focus-visible:bg-raised flex w-full items-center justify-between gap-4 rounded-lg px-2.5 py-2.5 text-left text-sm outline-none';
  return (
    <>
      {suggestedTimes().map(({ label, at }) => (
        <button key={label} type="button" className={row} onClick={() => onPick(at.toISOString())}>
          {label}
          <span className="text-muted-foreground">{fullTime(at)}</span>
        </button>
      ))}
      <div className="border-hairline mt-1 border-t pt-1">
        <button
          type="button"
          className={cn(row, 'justify-start gap-2.5')}
          onClick={() => setPicking(true)}
        >
          <CalendarDays className="size-4" />
          {m['outbox.pick']()}
        </button>
      </div>
    </>
  );
}

/** A day and a time, in the person's own zone. */
export function PickTime({
  initial = suggestedTimes()[0]!.at,
  maxDays,
  disabled,
  onBack,
  onPick,
}: {
  initial?: Date | string;
  maxDays: number;
  disabled?: boolean;
  onBack: () => void;
  onPick: (at: string) => void;
}) {
  const id = useId();
  const [start, startTime] = toDisplayTime(initial).split('T') as [string, string];
  const [day, setDay] = useState(start);
  const [time, setTime] = useState(startTime);
  const at = time ? fromDisplayTime(`${day}T${time}`) : null;
  const problem =
    at && at.getTime() <= Date.now()
      ? m['errors.scheduleInPast']()
      : at && at > addDays(Date.now(), maxDays)
        ? m['errors.scheduleOutOfRange']({ days: maxDays })
        : null;
  // The calendar works in this device's days, so it is given the day by its name alone.
  const local = (day: string) => new Date(`${day}T00:00`);

  return (
    <form
      className="space-y-3 p-2"
      onSubmit={(event) => {
        event.preventDefault();
        // The composer around it is not what is being submitted.
        event.stopPropagation();
        if (at && !problem) onPick(at.toISOString());
      }}
    >
      <Calendar
        mode="single"
        required
        initialFocus
        showOutsideDays={false}
        className="flex justify-center p-0"
        selected={local(day)}
        defaultMonth={local(day)}
        onSelect={(picked) => picked && setDay(format(picked, 'yyyy-MM-dd'))}
        disabled={{
          before: local(displayDay(Date.now())),
          after: local(displayDay(addDays(Date.now(), maxDays))),
        }}
      />
      <div className="space-y-1.5">
        <Label htmlFor={id} className="text-[13px]">
          {m['outbox.time']()}
        </Label>
        <Input
          id={id}
          type="time"
          required
          className={field}
          value={time}
          onChange={(event) => setTime(event.target.value)}
        />
        <p className="text-muted-foreground text-[13px]">{zoneText(at ?? new Date())}</p>
        {problem && (
          <p role="alert" className="text-destructive text-[13px]">
            {problem}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" className={subtleButton} onClick={onBack}>
          {m['outbox.back']()}
        </Button>
        <Button type="submit" className={primaryButton} disabled={!at || !!problem || disabled}>
          {at ? m['outbox.sendAt']({ time: fullTime(at) }) : m['outbox.sendLater']()}
        </Button>
      </div>
    </form>
  );
}
