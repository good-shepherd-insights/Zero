import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { displayTimezone, formatInDisplayTimezone, fromDisplayTime } from '@/lib/timezones';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import { useState } from 'react';
import { toast } from 'sonner';

type SnoozeDialogProps = {
  trigger?: React.ReactElement;
  onConfirm: (wakeAt: Date) => void;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function SnoozeDialog({
  trigger,
  onConfirm,
  open: controlledOpen,
  onOpenChange,
}: SnoozeDialogProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const open = controlledOpen !== undefined ? controlledOpen : uncontrolledOpen;
  const setOpen = onOpenChange ?? setUncontrolledOpen;
  // Dates and times are read and shown in the user's timezone setting, not the browser's.
  const now = new Date();
  const defaultDate = formatInDisplayTimezone(now, 'yyyy-MM-dd');
  const defaultTime = formatInDisplayTimezone(now, 'HH:mm');

  const [date, setDate] = useState<string>(defaultDate);
  const [time, setTime] = useState<string>(defaultTime);

  const handleSubmit = () => {
    const wakeDate = fromDisplayTime(`${date || defaultDate}T${time || defaultTime}`);

    if (wakeDate.getTime() <= Date.now()) {
      toast.error(m['common.mail.snoozeFuture']());
      return;
    }

    onConfirm(wakeDate);
    setOpen(false);
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{m['common.snooze.title']()}</DialogTitle>
          <DialogDescription>{m['common.snooze.description']()}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-4 py-2">
          <label className="text-sm font-medium">
            {m['common.mailDisplay.date']()}
            <Input
              type="date"
              min={defaultDate}
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
          </label>
          <label className="text-sm font-medium">
            {m['common.snooze.time']()}{' '}
            <span className="text-muted-foreground text-xs font-normal">({displayTimezone()})</span>
            <Input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
        </div>
        <DialogFooter className="flex justify-end gap-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            {m['common.actions.cancel']()}
          </Button>
          <Button onClick={handleSubmit}>{m['common.snooze.confirm']()}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
