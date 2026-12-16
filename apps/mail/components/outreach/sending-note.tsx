import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { useActiveConnection } from '@/hooks/use-connections';
import { localInput, when } from '@/lib/outreach/rules';
import { useTRPC } from '@/providers/query-provider';
import { nextOpening } from '@/lib/outreach/hours';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import { useState } from 'react';

const bare = (address: string) => (address.match(/<([^>]+)>/)?.[1] ?? address).trim().toLowerCase();

/**
 * Beside the composer's Send button, for a mailbox with outreach sending: when the mail will
 * really go (outside sending hours it waits), sends left today, and Schedule. Only for the
 * active mailbox, whose rules and usage these are.
 */
export function SendingNote({
  fromEmail,
  disabled,
  onSchedule,
}: {
  fromEmail?: string;
  disabled?: boolean;
  onSchedule: (at: string) => void;
}) {
  const trpc = useTRPC();
  const { data: active } = useActiveConnection();
  const sending = active?.capabilities?.sending;
  const own = !!active && (!fromEmail || bare(fromEmail) === active.email.toLowerCase());
  const on = !!sending && own;
  const { data: rules } = useQuery(
    trpc.sending.rules.queryOptions(undefined, { enabled: on && sending.sendingHours }),
  );
  const { data: usage } = useQuery(
    trpc.mail.sendingStatus.queryOptions(undefined, { enabled: on }),
  );
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState('');
  if (!on) return null;

  const hours = rules?.find((rule) => rule.kind === 'hours');
  const opens = hours && nextOpening(hours.timezone, hours.windows);
  const left = usage?.active ? Math.max(0, usage.dailyLimit - usage.sentToday) : null;
  const maxDays = sending.schedule?.maxDays;

  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {maxDays !== undefined && (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button variant="secondary" size="xs" disabled={disabled}>
              {m['sending.schedule']()}
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-auto space-y-2 p-3" align="start">
            <form
              className="flex items-center gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (!at) return;
                setOpen(false);
                onSchedule(new Date(at).toISOString());
              }}
            >
              <Input
                type="datetime-local"
                aria-label={m['sending.sendAt']()}
                className="h-8 w-auto"
                value={at}
                min={localInput(Date.now())}
                max={localInput(Date.now() + maxDays * 86_400_000)}
                onChange={(event) => setAt(event.target.value)}
                required
              />
              <Button size="xs" type="submit">
                {m['sending.scheduleSend']()}
              </Button>
            </form>
          </PopoverContent>
        </Popover>
      )}
      {opens && (
        <span>
          {(sending.queue ? m['sending.outsideHoursQueue'] : m['sending.outsideHours'])({
            time: when(opens.toISOString()),
          })}
        </span>
      )}
      {left !== null && (
        <span>
          {left > 0 ? m['sending.sendsLeft']({ count: left }) : m['sending.noSendsLeft']()}
        </span>
      )}
    </div>
  );
}
