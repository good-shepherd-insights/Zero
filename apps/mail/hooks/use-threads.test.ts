// @vitest-environment happy-dom
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { IGetThreadResponse } from '../../server/src/lib/driver/types';
import { makeQueryClient, TRPCProvider } from '@/providers/query-provider';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useThreadById, useThreads } from './use-threads';
import { getMailLoadState } from '@/lib/mail-load-state';
import { createRoot, type Root } from 'react-dom/client';
import { useActiveConnection } from './use-connections';
import { observable } from '@trpc/server/observable';
import { act, createElement, Fragment } from 'react';
import { useSearchValue } from './use-search-value';
import type { AppRouter } from '@zero/server/trpc';
import { createTRPCClient } from '@trpc/client';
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
/** What mail.get answers, and how often each other call was made. */
let answer: Partial<IGetThreadResponse>, calls: Record<string, number>;
let opened: ReturnType<typeof useThreadById>;
/** Whether the open mailbox must sign in again. */
let signedOut: boolean;
let shown: { rows: string[]; loading: boolean }, search: (value: string) => void;

const trpcClient = createTRPCClient<AppRouter>({
  links: [
    () =>
      ({ op }) =>
        observable((observer) => {
          const input = (op.input ?? {}) as { id: string; folder: string; q: string };
          if (op.path === 'drafts.get') drafts.push(input.id);
          calls[op.path] = (calls[op.path] ?? 0) + 1;
          if (op.path === 'mail.retryMailboxSync') answer = { messages: [], importing: true };
          const answers: Record<string, unknown> = {
            'mail.get': answer,
            'connections.getDefault': { id: 'box' },
            'connections.list': { connections: [], disconnectedIds: signedOut ? ['box'] : [] },
          };
          const threads = [{ id: `${input.folder}${input.q}`, summary: null }];
          setTimeout(() => {
            observer.next({
              result: { data: answers[op.path] ?? { threads, nextPageToken: null } },
            });
            observer.complete();
          }, ANSWER_MS);
        }),
  ],
});

const Draft = ({ id }: { id: string }) => {
  useDraft(id);
  return null;
};
const Opened = () => {
  opened = useThreadById('opened');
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
    folder === 'opened' && createElement(Opened),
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
  calls = {};
  signedOut = false;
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

it('an email still being imported is read again by itself until it is there', async () => {
  answer = { messages: [], importing: true };
  await open('opened');
  await answered();
  expect(opened.data?.importing).toBe(true);
  answer = { messages: [] };
  await act(() => vi.advanceTimersByTimeAsync(60_000 + ANSWER_MS));
  expect(opened.data?.importing).toBeUndefined();
  // Stored: nothing more to wait for.
  await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
  expect(calls['mail.get']).toBe(2);
});

it('an email whose import stopped is left alone until Retry starts it again', async () => {
  answer = { messages: [], importing: true, importBlocked: true };
  await open('opened');
  await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
  expect(calls['mail.get']).toBe(1);
  await act(async () => {
    opened.retry();
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(opened.isFetching).toBe(true);
  await answered();
  expect(opened.data).toMatchObject({ importing: true });
  expect(opened.data?.importBlocked).toBeUndefined();
  expect(calls['mail.retryMailboxSync']).toBe(1);
});

it('Retry on an email that failed to load only reads it again', async () => {
  answer = { messages: [] };
  await open('opened');
  await answered();
  await act(() => opened.retry());
  await answered();
  expect(calls).toMatchObject({ 'mail.get': 2 });
  expect(calls['mail.retryMailboxSync']).toBeUndefined();
});

it('no email offers Retry while its mailbox must sign in again; after that it waits again', async () => {
  signedOut = true;
  answer = { messages: [], importing: true, importBlocked: true };
  await open('opened');
  await answered();
  const state = () => getMailLoadState({ ...opened, ...opened.data, hasData: false });
  expect(state()).toBe('loading');
  // Signed in again: the server restarted every import, and the app reads both again.
  signedOut = false;
  answer = { messages: [], importing: true };
  await act(() => void queryClient.invalidateQueries());
  await answered();
  expect(opened.signedOut).toBe(false);
  expect(state()).toBe('loading');
});
