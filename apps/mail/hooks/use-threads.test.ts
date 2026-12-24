// @vitest-environment happy-dom
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import { makeQueryClient, TRPCProvider } from '@/providers/query-provider';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { useActiveConnection } from './use-connections';
import { observable } from '@trpc/server/observable';
import { act, createElement, Fragment } from 'react';
import { useSearchValue } from './use-search-value';
import type { AppRouter } from '@zero/server/trpc';
import { createTRPCClient } from '@trpc/client';
import { useThreads } from './use-threads';
import { useDraft } from './use-drafts';

let folder: string;
vi.mock('react-router', () => ({ useParams: () => ({ folder }) }));
vi.mock('@/hooks/use-labels-search', () => {
  const labels: string[] = [];
  return { default: () => ({ labels }) };
});
vi.mock('@/lib/auth-client', () => ({
  useSession: () => ({ data: { user: { id: 'me' } } }),
  signOut: vi.fn(),
}));

const ANSWER_MS = 400;
/** The drafts the app asked for. */
let drafts: string[];
let queryClient: QueryClient, root: Root, render: () => void;
let shown: { rows: string[]; loading: boolean }, search: (value: string) => void;

const trpcClient = createTRPCClient<AppRouter>({
  links: [
    () =>
      ({ op }) =>
        observable((observer) => {
          const input = op.input as { id: string; folder: string; q: string };
          if (op.path === 'drafts.get') drafts.push(input.id);
          const threads = [{ id: `${input.folder}${input.q}`, summary: null }];
          setTimeout(() => {
            observer.next({ result: { data: { threads, nextPageToken: null } } });
            observer.complete();
          }, ANSWER_MS);
        }),
  ],
});

const Draft = ({ id }: { id: string }) => {
  useDraft(id);
  return null;
};
/** Knows the open mailbox and reads each row of Drafts as a draft, as the mail list does. */
const List = () => {
  useActiveConnection();
  const [query, threads] = useThreads();
  const [value, setValue] = useSearchValue();
  shown = { rows: threads.map((thread) => thread.id), loading: query.isLoading };
  search = (q) => setValue({ ...value, value: q });
  const rows = folder === 'draft' ? threads : [];
  return createElement(
    Fragment,
    null,
    rows.map(({ id }) => createElement(Draft, { key: id, id })),
  );
};

const open = (name: string) => {
  folder = name;
  return act(render);
};
const answered = () => act(() => vi.advanceTimersByTimeAsync(2 * ANSWER_MS));

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  drafts = [];
  queryClient = makeQueryClient(null);
  root = createRoot(document.createElement('div'));
  render = () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(TRPCProvider, { trpcClient, queryClient } as never, createElement(List)),
      ),
    );
  await open('inbox');
  await act(() => search(''));
  await answered();
  expect(shown).toEqual({ rows: ['inbox'], loading: false });
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('another folder loads without the rows of the one before', async () => {
  await open('draft');
  expect(shown).toEqual({ rows: [], loading: true });
  await answered();
  expect(shown.rows).toEqual(['draft']);
  expect(drafts).toEqual(['draft']);
});

it('a changed search keeps the rows until its own arrive', async () => {
  await act(() => search(' fan'));
  expect(shown).toEqual({ rows: ['inbox'], loading: false });
  await answered();
  expect(shown.rows).toEqual(['inbox fan']);
});

it('rows kept for a search are not kept for the next folder', async () => {
  await act(() => search(' fan'));
  await open('draft');
  expect(shown).toEqual({ rows: [], loading: true });
});

it('rows kept for a search go when the mailbox changes', async () => {
  await act(() => search(' fan'));
  // What useSwitchMailbox does.
  await act(async () => {
    void queryClient.resetQueries();
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(shown).toEqual({ rows: [], loading: true });
});
