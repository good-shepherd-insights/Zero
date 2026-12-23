import { useActiveConnection } from '@/hooks/use-connections';
import { nextOpening } from '@zero/server/sending-hours';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import { when } from '@/lib/outreach/rules';
import { m } from '@/paraglide/messages';

const bare = (address: string) => (address.match(/<([^>]+)>/)?.[1] ?? address).trim().toLowerCase();

/**
 * Beside the composer's Send button, for a mailbox with outreach sending: when the mail will
 * really go (outside sending hours it waits), and sends left today. Only for the active mailbox, whose rules and usage these are.
 */
export function SendingNote({ fromEmail }: { fromEmail?: string }) {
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
  if (!on) return null;

  const hours = rules?.find((rule) => rule.kind === 'hours');
  const opens = hours && nextOpening(hours.timezone, hours.windows);
  const left = usage?.active ? Math.max(0, usage.dailyLimit - usage.sentToday) : null;

  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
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
