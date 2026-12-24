import type { PersistedClient } from '@tanstack/react-query-persist-client';
import type { QueryClient, QueryKey } from '@tanstack/react-query';

/**
 * The mailbox this tab shows. It stays when another tab or device opens another one, and through a
 * reload; a new tab gets the one opened last, from the server.
 */
const KEY = 'tab-mailbox';
export const tabMailbox = () => sessionStorage.getItem(KEY);

/** The mailbox the cached data is from: none until the server has said, after a load or a switch. */
let cached: string | null = null;

const show = (id: string | null) =>
  id ? sessionStorage.setItem(KEY, id) : sessionStorage.removeItem(KEY);

/**
 * Says in a request which mailbox it is for: the one its context names, else the one shown when it
 * leaves. The server checks that it is the person's own.
 */
export const mailboxHeader = (request?: { opList: { context: { mailbox?: string | null } }[] }) => {
  // Each request goes alone (maxItems: 1), so the first is the only one.
  const id = request?.opList[0]?.context.mailbox ?? tabMailbox();
  return id ? { 'X-Mailbox-Id': id } : {};
};

/** A saved cache is only for a tab that shows the mailbox it was read from. */
type SavedCache = PersistedClient & { mailbox?: string | null };
export const taggedCache = (client: PersistedClient): SavedCache => ({
  ...client,
  mailbox: cached,
});
export const ownCache = (saved?: SavedCache) =>
  saved?.mailbox && saved.mailbox === tabMailbox() ? saved : undefined;

const isCall = (key: QueryKey | undefined, router: string, call: string) =>
  Array.isArray(key?.[0]) && key[0][0] === router && key[0][1] === call;
const isOpenMailbox = ({ queryKey }: { queryKey: QueryKey }) =>
  isCall(queryKey, 'connections', 'getDefault');

/**
 * What waits for its Undo time and belongs to the mailbox shown now. A request names its mailbox
 * when it leaves, so all of it is sent before a switch, and dropped when the mailbox is gone.
 */
type Waiting = { send: () => Promise<unknown>; drop: () => void };
const waiting = new Set<Waiting>();
/** Returns what takes it off again: true the first time, so it is sent or undone only once. */
export const untilSwitch = (action: Waiting) => {
  waiting.add(action);
  return () => waiting.delete(action);
};
const dropWaiting = () => waiting.forEach(({ drop }) => drop());

/** Keeps the tab's mailbox to what the person opens in it, and to what the server says it is. */
export const followMailbox = (queryClient: QueryClient) => {
  // The switch itself is asked for only after this.
  queryClient.getMutationCache().config.onMutate = async (_, { options }) => {
    if (isCall(options.mutationKey, 'connections', 'setDefault'))
      await Promise.allSettled([...waiting].map(({ send }) => send()));
  };

  queryClient.getMutationCache().subscribe((event) => {
    if (event.type !== 'updated' || event.action.type !== 'success') return;
    const { options, state } = event.mutation;
    if (!isCall(options.mutationKey, 'connections', 'setDefault')) return;
    dropWaiting(); // done while the switch was on its way, too late to be sent before it
    // What is cached is still the other mailbox's, until the switch has emptied it.
    cached = null;
    show((state.variables as { connectionId: string }).connectionId);
  });

  queryClient.getQueryCache().subscribe((event) => {
    if (event.type !== 'updated') return;
    const { action, query } = event;
    if (action.type === 'error') {
      const { data } = action.error as { data?: { reason?: string } };
      // Only the tab's own mailbox is refused so. Asking again says which one it shows now.
      if (data?.reason === 'openMailboxGone' && !isOpenMailbox(query))
        void queryClient.invalidateQueries({ predicate: isOpenMailbox });
    }
    if (action.type !== 'success' || !isOpenMailbox(query)) return;
    const id = (query.state.data as { id: string } | null)?.id ?? null;
    const before = cached ?? tabMailbox();
    cached = id;
    show(id);
    if (!id || !before || before === id) return;
    dropWaiting();
    // The one it showed is gone. Its addresses go at once, so nothing can be sent from them, and so
    // does an open email, which can't be answered now. The rest is read again in place.
    queryClient.removeQueries({ predicate: (query) => !query.getObserversCount() });
    void queryClient.resetQueries({
      predicate: ({ queryKey }) =>
        isCall(queryKey, 'mail', 'getEmailAliases') || isCall(queryKey, 'mail', 'get'),
    });
    void queryClient.invalidateQueries({ predicate: (query) => !isOpenMailbox(query) });
  });
};
