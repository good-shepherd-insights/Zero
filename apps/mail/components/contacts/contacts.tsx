import {
  SettingsGroup,
  field,
  iconButton,
  primaryButton,
  rowDescription,
  rowTitle,
  subtleButton,
} from '@/components/settings/settings-ui';
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import {
  ChevronLeft,
  ChevronRight,
  EyeOff,
  Pencil,
  Plus,
  Search,
  Trash2,
  Users,
} from 'lucide-react';
import { SidebarToggle } from '@/components/ui/sidebar-toggle';
import { LoadFailed } from '@/components/ui/load-failed';
import { useTRPC } from '@/providers/query-provider';
import { parseAsBoolean, useQueryState } from 'nuqs';
import { useDebounce } from '@/hooks/use-debounce';
import { ContactDialog } from './contact-dialog';
import { ContactAvatar } from './contact-avatar';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { errorText } from '@/lib/error-text';
import { cn, formatDate } from '@/lib/utils';
import type { ParsedMessage } from '@/types';
import { m } from '@/paraglide/messages';
import { Link } from 'react-router';
import { useState } from 'react';
import { toast } from 'sonner';

type Person = { email: string; name: string };
/** Long ones wrap, so they can always be read in full. */
const wraps = '[overflow-wrap:anywhere]';
const nameOf = ({ name, email }: Person) => name || email;

type Message = Pick<ParsedMessage, 'sender' | 'to' | 'cc' | 'bcc'>;
const isWith = ({ sender, to, cc, bcc }: Message, email: string) =>
  [sender, ...to, ...(cc ?? []), ...(bcc ?? [])].some((each) => each.email.toLowerCase() === email);

/** The people of one mailbox: those it writes to, its business, and the ones it hides. */
export function Contacts({ connectionId }: { connectionId: string }) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const [selected, setSelected] = useQueryState('contact');
  const [showHidden, setShowHidden] = useQueryState('hidden', parseAsBoolean.withDefault(false));
  const [typed, setTyped] = useState('');
  const [query, setQuery] = useState('');
  const search = useDebounce(setQuery, 200);
  const clearSearch = () => {
    setTyped('');
    setQuery('');
    search('');
  };
  const [editing, setEditing] = useState<Person | 'new' | null>(null);

  const list = useInfiniteQuery(
    trpc.contacts.list.infiniteQueryOptions(
      { connectionId, query, hidden: showHidden },
      {
        getNextPageParam: (page) => page.nextOffset,
        placeholderData: keepPreviousData,
        // Its mail is still being read for people: more may come.
        refetchInterval: ({ state }) => (state.data?.pages[0]?.reading ? 3000 : false),
      },
    ),
  );
  const onSettled = () => queryClient.invalidateQueries({ queryKey: trpc.contacts.pathKey() });
  const onError = (error: unknown) => toast.error(errorText(error));
  const setHidden = useMutation(trpc.contacts.setHidden.mutationOptions({ onSettled, onError }));
  const setDeleted = useMutation(trpc.contacts.setDeleted.mutationOptions({ onSettled, onError }));

  const [first] = list.data?.pages ?? [];
  const people = list.data?.pages.flatMap((page) => page.people) ?? [];
  const colleagues = first?.colleagues ?? [];
  const everyone = [...people, ...colleagues];
  const person = everyone.find((each) => each.email === selected);
  // Beside the list there is room for someone from the start; on a phone the list comes first.
  const shown = person ?? everyone[0];
  const empty = list.isSuccess && !query && !everyone.length;

  const hide = ({ email }: Person, hidden: boolean) =>
    setHidden.mutate({ connectionId, email, hidden });
  const remove = (person: Person) => {
    const { email } = person;
    void setSelected(null);
    setDeleted.mutate(
      { connectionId, email, deleted: true },
      {
        onSuccess: () =>
          toast(m['contacts.deleted']({ name: nameOf(person) }), {
            action: {
              label: m['contacts.undo'](),
              onClick: () => setDeleted.mutate({ connectionId, email, deleted: false }),
            },
          }),
      },
    );
  };

  const row = (each: Person) => (
    <li key={each.email}>
      <button
        type="button"
        aria-current={shown?.email === each.email || undefined}
        className={cn(
          'hover:bg-raised flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left',
          shown?.email === each.email && 'md:bg-raised',
        )}
        onClick={() => void setSelected(each.email)}
      >
        <ContactAvatar {...each} />
        <span className="min-w-0">
          <span className={cn(rowTitle, wraps, 'block')}>{nameOf(each)}</span>
          {each.name && <span className={cn(rowDescription, wraps, 'block')}>{each.email}</span>}
        </span>
      </button>
    </li>
  );
  const group = (title: string, members: Person[]) =>
    members.length > 0 && (
      <section aria-label={title}>
        <h2 className="px-2.5 pb-1.5 pt-3 text-[13px] font-semibold">{title}</h2>
        <ul>{members.map(row)}</ul>
      </section>
    );
  const addButton = (
    <Button
      variant="ghost"
      className={cn(
        subtleButton,
        'gap-1.5',
        // Only the plus on a phone, beside the list's title.
        !empty &&
          'max-md:size-8 max-md:border-0 max-md:bg-transparent max-md:p-0 max-md:dark:bg-transparent',
      )}
      onClick={() => setEditing('new')}
    >
      <Plus className={cn('size-3.5', !empty && 'max-md:size-5')} />
      <span className={cn(!empty && 'max-md:sr-only')}>
        {empty ? m['contacts.addContact']() : m['contacts.add']()}
      </span>
    </Button>
  );
  const more = list.hasNextPage && (
    <Button
      variant="ghost"
      className={cn(subtleButton, 'mt-2 w-full')}
      disabled={list.isFetchingNextPage}
      onClick={() => void list.fetchNextPage()}
    >
      {m['contacts.more']()}
    </Button>
  );

  return (
    <div className="flex h-full">
      <div
        className={cn(
          'flex w-full min-w-0 flex-col md:border-r',
          !showHidden && !empty && 'md:w-[300px] md:shrink-0 lg:w-[340px]',
          !showHidden && person && 'max-md:hidden',
        )}
      >
        <header className="flex h-14 shrink-0 items-center gap-1 px-3">
          {showHidden ? (
            <Button
              variant="ghost"
              className={iconButton}
              aria-label={m['contacts.back']()}
              onClick={() => {
                clearSearch();
                void setShowHidden(null);
              }}
            >
              <ChevronLeft />
            </Button>
          ) : (
            <SidebarToggle className="md:hidden" />
          )}
          <h1 className="min-w-0 flex-1 truncate px-1 text-base font-semibold">
            {showHidden ? m['contacts.hidden']() : m['navigation.sidebar.contacts']()}
          </h1>
          {!showHidden && !empty && addButton}
        </header>
        {!empty && (
          <div className="relative mx-3 shrink-0">
            <Search className="text-muted-foreground absolute left-2.5 top-1/2 size-4 -translate-y-1/2" />
            <Input
              type="search"
              aria-label={m['contacts.search']()}
              placeholder={m['contacts.search']()}
              className={cn(field, 'pl-8')}
              value={typed}
              maxLength={200}
              onChange={(event) => {
                setTyped(event.target.value);
                search(event.target.value);
              }}
            />
          </div>
        )}
        <div
          className={cn(
            'min-h-0 flex-1 overflow-y-auto px-3 pb-3',
            // On a phone the hidden ones follow right after the list.
            !empty && !showHidden && 'max-md:flex-initial',
          )}
        >
          {list.isError && (
            <div className="p-3">
              <LoadFailed
                error={list.error}
                text={m['contacts.loadFailed']()}
                onRetry={list.refetch}
              />
            </div>
          )}
          {showHidden ? (
            <div className="max-w-[600px] space-y-2 pt-3">
              <p className={rowDescription}>{m['contacts.hiddenHint']()}</p>
              {people.length > 0 && (
                <SettingsGroup>
                  {people.map((each) => (
                    <div key={each.email} className="flex items-center gap-3 px-3 py-2.5">
                      <ContactAvatar {...each} />
                      <div className="min-w-0 flex-1">
                        <p className={cn(rowTitle, wraps)}>{nameOf(each)}</p>
                        {each.name && <p className={cn(rowDescription, wraps)}>{each.email}</p>}
                      </div>
                      <Button
                        variant="ghost"
                        className={subtleButton}
                        aria-label={m['contacts.unhideNamed']({ name: nameOf(each) })}
                        onClick={() => hide(each, false)}
                      >
                        {m['contacts.unhide']()}
                      </Button>
                    </div>
                  ))}
                </SettingsGroup>
              )}
              {more}
            </div>
          ) : empty ? (
            <div className="flex h-full flex-col items-center justify-center gap-1.5 text-center">
              <Users className="text-muted-foreground mb-1 size-5" />
              <p className="text-sm font-medium">{m['contacts.none']()}</p>
              <p className={cn(rowDescription, 'mb-2')}>
                {first?.reading ? m['contacts.reading']() : m['contacts.noneHint']()}
              </p>
              {addButton}
            </div>
          ) : (
            <>
              {group(m['contacts.people'](), people)}
              {more}
              {group(m['contacts.business'](), colleagues)}
              {query && list.isSuccess && !everyone.length && (
                <p className={cn(rowDescription, 'p-3')}>{m['contacts.noMatch']()}</p>
              )}
            </>
          )}
        </div>
        {!showHidden && !!first?.hiddenCount && (
          <button
            type="button"
            className="text-muted-foreground hover:text-foreground mx-3 flex shrink-0 items-center gap-2.5 border-t px-2.5 py-3.5 text-left text-sm"
            onClick={() => {
              clearSearch();
              void setShowHidden(true);
            }}
          >
            <EyeOff className="size-4" />
            <span className="flex-1">{m['contacts.hidden']()}</span>
            {first.hiddenCount}
            <ChevronRight className="size-4" />
          </button>
        )}
      </div>
      {!showHidden && shown && (
        <Details
          key={shown.email}
          person={shown}
          className={person ? undefined : 'max-md:hidden'}
          onBack={() => void setSelected(null)}
          onHide={() => {
            void setSelected(null);
            hide(shown, true);
          }}
          // The business says who its people are.
          {...(!colleagues.includes(shown) && {
            onEdit: () => setEditing(shown),
            onDelete: () => remove(shown),
          })}
        />
      )}
      <ContactDialog
        connectionId={connectionId}
        editing={editing}
        onClose={() => setEditing(null)}
        onSaved={(email) => {
          setEditing(null);
          // What is searched for may not find them.
          clearSearch();
          void setSelected(email);
          void onSettled();
        }}
      />
    </div>
  );
}

function Details({
  person,
  className,
  onBack,
  onEdit,
  onHide,
  onDelete,
}: {
  person: Person;
  className?: string;
  onBack: () => void;
  onEdit?: () => void;
  onHide: () => void;
  onDelete?: () => void;
}) {
  const trpc = useTRPC();
  const [, setComposeOpen] = useQueryState('isComposeOpen');
  const [, setTo] = useQueryState('to');
  const { email } = person;
  const recent = useQuery(
    trpc.mail.listThreads.queryOptions({
      folder: '',
      q: `from:${email} OR to:${email}`,
      maxResults: 5,
    }),
  );
  // Where the search couldn't apply all of that, some are missing, so none are shown. It can also
  // find joann@ for ann@, so each one's newest email decides.
  const found = recent.data?.ignoredOperators?.length ? [] : (recent.data?.threads ?? []);
  const cutShort = recent.data?.incomplete && !recent.data.threads.length;
  const sentAt = ({ summary }: (typeof found)[number]) => Date.parse(summary!.latest.receivedOn);
  // A newer draft moves a conversation up in a search, so they are put in order of the dates shown.
  const threads = found
    .filter(({ summary }) => summary && isWith(summary.latest, email))
    .sort((a, b) => sentAt(b) - sentAt(a));

  return (
    <div className={cn('min-w-0 flex-1 overflow-y-auto p-4 md:p-5', className)}>
      <div className="flex items-center gap-1">
        <Button
          variant="ghost"
          className={cn(iconButton, 'md:hidden')}
          aria-label={m['contacts.back']()}
          onClick={onBack}
        >
          <ChevronLeft />
        </Button>
        <div className="flex-1" />
        {onEdit && (
          <Button
            variant="ghost"
            className={iconButton}
            aria-label={m['contacts.edit']()}
            title={m['contacts.edit']()}
            onClick={onEdit}
          >
            <Pencil />
          </Button>
        )}
        <Button
          variant="ghost"
          className={iconButton}
          aria-label={m['contacts.hide']()}
          title={m['contacts.hide']()}
          onClick={onHide}
        >
          <EyeOff />
        </Button>
        {onDelete && (
          <Button
            variant="ghost"
            className={iconButton}
            aria-label={m['contacts.delete']()}
            title={m['contacts.delete']()}
            onClick={onDelete}
          >
            <Trash2 />
          </Button>
        )}
      </div>
      <div className="mt-3 flex items-center gap-4">
        <ContactAvatar {...person} className="size-14 [&>*]:text-lg" />
        <div className="min-w-0">
          <h2 className={cn(wraps, 'text-lg font-semibold')}>{nameOf(person)}</h2>
          {person.name && <p className={cn(wraps, 'text-muted-foreground text-sm')}>{email}</p>}
        </div>
      </div>
      <Button
        className={cn(primaryButton, 'mt-5 gap-1.5')}
        onClick={() => {
          void setTo(email);
          void setComposeOpen('true');
        }}
      >
        <Pencil className="size-3.5" />
        {m['common.commandPalette.commands.newEmail']()}
      </Button>
      {(recent.isError || cutShort) && (
        <div className="mt-6">
          <LoadFailed
            error={recent.error}
            text={m['contacts.recentFailed']()}
            onRetry={recent.refetch}
          />
        </div>
      )}
      {threads.length > 0 && (
        <section className="mt-6 max-w-[640px] space-y-2" aria-labelledby="recent-emails">
          <h3 id="recent-emails" className="text-sm font-semibold">
            {m['contacts.recent']()}
          </h3>
          <SettingsGroup>
            {threads.map(({ id, summary }) => (
              <Link
                key={id}
                to={`/mail/inbox?threadId=${encodeURIComponent(id)}`}
                className="hover:bg-raised flex items-center justify-between gap-3 px-3.5 py-3"
              >
                <span className="truncate text-sm">
                  {summary!.latest.subject || m['contacts.noSubject']()}
                </span>
                <span className={cn(rowDescription, 'shrink-0')}>
                  {formatDate(summary!.latest.receivedOn)}
                </span>
              </Link>
            ))}
          </SettingsGroup>
        </section>
      )}
    </div>
  );
}
