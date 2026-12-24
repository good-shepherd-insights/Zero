import { useCallback, useMemo, useRef, useState, useEffect } from 'react';
import { useListInput, useThreads } from '@/hooks/use-threads';
import { useActiveConnection } from '@/hooks/use-connections';
import { trpcClient } from '@/providers/query-provider';
import { useMail } from '@/components/mail/use-mail';
import { Checkbox } from '@/components/ui/checkbox';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { Check } from '../icons/icons';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

const NOTICE = 'select-all';

export default function SelectAllCheckbox({ className }: { className?: string }) {
  const [mail, setMail] = useMail();
  const [, loadedThreads] = useThreads();
  const listInput = useListInput();
  const { data: activeConnection } = useActiveConnection();

  const [isFetchingIds, setIsFetchingIds] = useState(false);
  const list = useRef<AbortSignal>(null);

  const checkboxRef = useRef<HTMLButtonElement>(null);

  const loadedIds = useMemo(() => loadedThreads.map((t) => t.id), [loadedThreads]);

  const isAllLoadedSelected = useMemo(() => {
    if (loadedIds.length === 0) return false;
    return loadedIds.every((id) => mail.bulkSelected.includes(id));
  }, [loadedIds, mail.bulkSelected]);

  const isIndeterminate = useMemo(() => {
    return mail.bulkSelected.length > 0 && !isAllLoadedSelected;
  }, [mail.bulkSelected.length, isAllLoadedSelected]);

  const fetchAllMatchingThreadIds = useCallback(
    async (signal: AbortSignal) => {
      const ids: string[] = [];
      let cursor = '';
      const MAX_PER_PAGE = 500;

      try {
        while (!signal.aborted) {
          const page = await trpcClient.mail.listThreads.query({
            ...listInput,
            maxResults: MAX_PER_PAGE,
            cursor,
          });
          if (page?.threads?.length) {
            ids.push(...page.threads.map((t: { id: string }) => t.id));
          }
          if (!page?.nextPageToken) break;
          cursor = page.nextPageToken;
        }
      } catch (err) {
        console.error('Failed to fetch all thread IDs', err);
        toast.error(errorText(err, m['common.mail.selectAllFailed']()));
      }

      return ids;
    },
    [listInput],
  );

  const handleToggle = useCallback(() => {
    if (isFetchingIds) return;

    if (mail.bulkSelected.length) {
      setMail((prev) => ({ ...prev, bulkSelected: [] }));
      return;
    }

    setMail((prev) => ({ ...prev, bulkSelected: loadedIds }));

    const signal = list.current!;
    toast(m['common.mail.pageSelected']({ count: loadedIds.length }), {
      id: NOTICE,
      action: {
        label: m['common.mail.selectAllConversations'](),
        onClick: async () => {
          try {
            setIsFetchingIds(true);
            const allIds = await fetchAllMatchingThreadIds(signal);
            setIsFetchingIds(false);
            if (!signal.aborted) setMail((prev) => ({ ...prev, bulkSelected: allIds }));
          } catch (err) {
            console.error(err);
            setIsFetchingIds(false);
            toast.error(m['common.mail.selectAllFailed']());
          }
        },
      },
      className: 'w-auto! whitespace-nowrap',
    });
  }, [isFetchingIds, mail.bulkSelected.length, loadedIds, fetchAllMatchingThreadIds, setMail]);

  // With another list the notice goes, and ids still on their way are not selected there.
  useEffect(() => {
    const end = new AbortController();
    list.current = end.signal;
    return () => {
      end.abort();
      toast.dismiss(NOTICE);
    };
  }, [listInput, activeConnection?.id]);

  return (
    <div className="flex items-center gap-2">
      <Checkbox
        ref={checkboxRef}
        disabled={isFetchingIds}
        checked={isIndeterminate ? 'indeterminate' : isAllLoadedSelected}
        onCheckedChange={handleToggle}
        className={cn('hidden', className)}
        id="select-all"
      />
      <label
        htmlFor="select-all"
        className={cn(
          'text-muted-foreground flex items-center gap-1 text-xs font-medium transition-colors',
          isIndeterminate && 'text-primary',
        )}
      >
        <span
          className={cn(
            'border-muted-foreground flex items-center justify-center rounded border p-0.5 transition-colors',
            {
              'border-primary bg-primary': isAllLoadedSelected,
            },
          )}
        >
          <Check
            className={cn('text-muted-foreground/30 h-2 w-2 transition-colors', {
              'text-foreground': isAllLoadedSelected,
            })}
          />
        </span>
        {/* Below 16rem of header the words go (still read out), so the folder title keeps room. */}
        <span className="@[16rem]:not-sr-only sr-only">{m['common.mail.selectAll']()}</span>
      </label>
    </div>
  );
}
