import { useGettingStarted, type Item } from './use-getting-started';
import { useTRPC } from '@/providers/query-provider';
import { Progress } from '@/components/ui/progress';
import { useQuery } from '@tanstack/react-query';
import { useLabels } from '@/hooks/use-labels';
import { rowList } from '@/lib/row-styles';
import { useNavigate } from 'react-router';
import { m } from '@/paraglide/messages';
import { Check } from 'lucide-react';
import { cn } from '@/lib/utils';

/** Where an item's Show me goes: its link, or the practice mail or inbox with its tip open. */
export function useShowMe() {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const { userLabels } = useLabels();
  const { data: options } = useQuery(trpc.connections.cloudflare.options.queryOptions());
  const { markDone } = useGettingStarted();
  const practice = userLabels.find((label) => label.name === options?.practiceLabel)?.id;
  return (item: Item) => {
    if (item.show?.to) {
      void markDone(item.id);
      return navigate(item.show.to);
    }
    const folder = item.show?.practice && practice ? encodeURIComponent(practice) : 'inbox';
    return navigate(`/mail/${folder}?tip=${item.id}`);
  };
}

/** The getting-started list: on the home screen until hidden, and always in Settings. */
export function Checklist({ inSettings = false }: { inSettings?: boolean }) {
  const { items, left, pending, address, state, save } = useGettingStarted();
  const showMe = useShowMe();
  const done = items.length - left;
  const progress = { done, total: items.length };

  return (
    <div className="flex flex-col gap-5">
      {!inSettings && (
        <div className="space-y-1">
          <h1 className="text-base font-medium">
            {pending ? m['gettingStarted.titlePending']() : m['gettingStarted.title']()}
          </h1>
          <p className="text-muted-foreground text-[13px] leading-snug">
            {pending
              ? m['gettingStarted.progressPending']({ ...progress, address })
              : m['gettingStarted.progress'](progress)}
          </p>
        </div>
      )}
      <Progress
        value={(done / items.length) * 100}
        aria-label={m['gettingStarted.done'](progress)}
        className="h-1.5"
      />
      <div className={rowList}>
        {items.map((item) => (
          <div key={item.id} className="flex items-center gap-3 px-4 py-3">
            <span
              aria-hidden="true"
              className={cn(
                'flex size-[18px] shrink-0 items-center justify-center rounded-full',
                item.done ? 'bg-[#006FFE] text-white' : 'border-muted-foreground/60 border-[1.5px]',
              )}
            >
              {item.done && <Check className="size-3" />}
            </span>
            <div className="min-w-0 flex-1 space-y-0.5">
              <span
                className={cn(
                  'text-sm font-medium leading-snug',
                  item.done && 'text-muted-foreground line-through',
                )}
              >
                {item.title}
                {item.done && <span className="sr-only"> ({m['gettingStarted.isDone']()})</span>}
              </span>
              {!item.done && item.hint && (
                <p className="text-muted-foreground text-[13px] leading-snug">
                  {(pending && item.hintPending) || item.hint}
                </p>
              )}
            </div>
            {!item.done && item.show && (
              <button
                type="button"
                onClick={() => void showMe(item)}
                className="bg-muted focus-visible:ring-ring h-7.5 inline-flex shrink-0 items-center rounded-lg px-2.5 text-[13px] focus-visible:outline-none focus-visible:ring-2"
              >
                {m['gettingStarted.showMe']()}
              </button>
            )}
          </div>
        ))}
      </div>
      {inSettings ? (
        state?.checklistHidden && (
          <button
            type="button"
            onClick={() => void save({ checklistHidden: false })}
            className="text-muted-foreground self-start text-xs underline"
          >
            {m['gettingStarted.showOnHome']()}
          </button>
        )
      ) : (
        <button
          type="button"
          onClick={() => void save({ checklistHidden: true })}
          className="text-muted-foreground self-start text-xs underline"
        >
          {m['gettingStarted.hide']()}
        </button>
      )}
    </div>
  );
}
