import { buildCategorySearchValue, useCategorySettings } from '@/hooks/use-categories';
import { listQuery, useSearchValue } from '@/hooks/use-search-value';
import { useActiveConnection } from '@/hooks/use-connections';
import useSearchLabels from '@/hooks/use-labels-search';
import { useThreads } from '@/hooks/use-threads';
import { formatDateTime } from '@/lib/timezones';
import { m } from '@/paraglide/messages';
import { listEnd } from '@/lib/list-end';
import { useParams } from 'react-router';
import { useQueryState } from 'nuqs';

/** What the open mail list says about mail it doesn't show. */
export const useListNotes = () => {
  const { folder } = useParams<{ folder: string }>();
  const [query, threads] = useThreads();
  const [search] = useSearchValue();
  const { labels } = useSearchLabels();
  const categories = useCategorySettings();
  const app = useActiveConnection().data?.capabilities?.recentOnly?.app;
  const q = listQuery(search, folder);
  // The inbox's own list has a query too: its All Mail category.
  const plain = !labels.length && (!q || q === buildCategorySearchValue(['All Mail'], categories));
  // Rows kept from the list before this one say nothing about this one.
  const page = query.isPlaceholderData ? undefined : query.data?.pages.at(-1);
  return {
    app,
    end: listEnd({ page, hasMore: query.hasNextPage, empty: !threads.length, plain, app }),
    incomplete: page?.incomplete,
    stuckSince: plain && app ? page?.stuckSince : undefined,
  };
};

/** Above the mail list, when its folder could not be read for a while. */
export function StuckNote() {
  const { stuckSince, app = '' } = useListNotes();
  if (!stuckSince) return null;
  return (
    <div role="status" className="text-muted-foreground border-b px-4 py-3 text-[13px] leading-5">
      <p>
        {m['common.mail.notUpdatedSince']({
          date: formatDateTime(stuckSince, { month: 'long', day: 'numeric' }),
          time: formatDateTime(stuckSince, { hour: 'numeric', minute: '2-digit' }),
        })}
      </p>
      <p>{m['common.mail.newerMailIn']({ app })}</p>
    </div>
  );
}

/** After the last row, or in place of the rows when a search ended before it found any. */
export function ListEndNote({ end, app = '' }: { end: ReturnType<typeof listEnd>; app?: string }) {
  const [, setSearchOpen] = useQueryState('isCommandPaletteOpen');
  if (!end) return null;
  if (end === 'unfinished')
    return (
      <div className="text-muted-foreground text-sm">
        <p>{m['common.mail.searchUnfinished']({ app })}</p>
        <p>{m['common.mail.searchUnfinishedHint']()}</p>
      </div>
    );
  return (
    <div className="text-muted-foreground px-4 py-3 text-center text-[13px] leading-5">
      {end === 'older' ? (
        <p>
          {m['common.mail.olderMailIn']({ app })}{' '}
          <button
            type="button"
            className="text-foreground underline underline-offset-2"
            onClick={() => void setSearchOpen('true')}
          >
            {m['common.searchBar.search']()}
          </button>{' '}
          {m['common.mail.olderMailHint']()}
        </p>
      ) : (
        <>
          <p>{m['common.mail.moreMatches']()}</p>
          <p>{m['common.mail.moreMatchesHint']()}</p>
        </>
      )}
    </div>
  );
}
