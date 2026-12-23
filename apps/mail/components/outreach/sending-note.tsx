import { useActiveConnection } from '@/hooks/use-connections';
import { sendingNotes } from '@/lib/outreach/status-text';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';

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

  const notes = sendingNotes(
    usage,
    rules?.find((rule) => rule.kind === 'hours'),
    sending.queue,
  );
  return (
    <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
      {notes.map((note) => (
        <span key={note}>{note}</span>
      ))}
    </div>
  );
}
