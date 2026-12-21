import { useGettingStarted } from './use-getting-started';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import { useLabels } from '@/hooks/use-labels';
import { m } from '@/paraglide/messages';
import { Link } from 'react-router';
import { X } from 'lucide-react';
import { Tip } from './tip';

/**
 * Above the mail list: while the domain connects, that nothing is sent or received yet; once it
 * is live, that the address works (until closed). Also mounts the checklist's tip card.
 */
export function MailboxNote() {
  const { pending, live, domain, address, state, save } = useGettingStarted();
  return (
    <>
      {pending && (
        <div
          role="status"
          className="border-warning-border bg-warning-subtle mx-2 mb-2 flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-[13px]"
        >
          <span aria-hidden="true" className="bg-warning mt-1.5 size-2 shrink-0 rounded-full" />
          <span className="flex-1 leading-[19px]">
            <span className="font-medium">{m['gettingStarted.pendingNote']({ domain })}</span>{' '}
            <span className="text-muted-foreground">{m['gettingStarted.pendingNoteMore']()}</span>{' '}
            <Link to="/settings/connections" className="underline">
              {m['gettingStarted.seeStatus']()}
            </Link>
          </span>
        </div>
      )}
      {live && !state?.liveSeen && (
        <div
          role="status"
          className="border-success-border bg-success-subtle mx-2 mb-2 flex items-start gap-2.5 rounded-lg border px-3.5 py-3 text-[13px]"
        >
          <span aria-hidden="true" className="bg-success mt-1.5 size-2 shrink-0 rounded-full" />
          <span className="flex-1 leading-[19px]">
            <span className="font-medium">{m['gettingStarted.liveNote']({ address })}</span>{' '}
            <span className="text-muted-foreground">{m['gettingStarted.liveNoteMore']()}</span>
          </span>
          <button
            type="button"
            onClick={() => void save({ liveSeen: true })}
            aria-label={m['gettingStarted.close']()}
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring -m-1 rounded p-1 focus-visible:outline-none focus-visible:ring-2"
          >
            <X className="size-3.5" />
          </button>
        </div>
      )}
      <Tip />
    </>
  );
}

/** "Practice: only you see this" beside a practice thread's subject. */
export function PracticeChip({ tags }: { tags?: { id: string }[] }) {
  const trpc = useTRPC();
  const { state } = useGettingStarted();
  const { userLabels } = useLabels();
  const { data: options } = useQuery(trpc.connections.cloudflare.options.queryOptions());
  // By id: a thread's stored tags carry a label's name only if it had it on arrival. Only a
  // mailbox opened before its domain was live got practice mail; a Gmail label of that name is not it.
  const practice = userLabels.find((label) => label.name === options?.practiceLabel)?.id;
  if (!state?.pending || !practice || !tags?.some((tag) => tag.id === practice)) return null;
  return (
    <span className="bg-muted shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px] font-normal">
      {m['gettingStarted.practiceChip']()}
    </span>
  );
}
