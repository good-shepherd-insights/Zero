// @vitest-environment happy-dom
import { onlineManager, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { makeQueryClient, TRPCProvider, useTRPC } from '@/providers/query-provider';
import { IncomingMessageType, NotificationProvider } from './party';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useUnifiedInbox } from '@/hooks/use-unified-inbox';
import { createRoot, type Root } from 'react-dom/client';
import { act, createElement, useEffect } from 'react';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@zero/server/trpc';
import { useThreads } from '@/hooks/use-threads';
import { createTRPCClient } from '@trpc/client';

let onMessage: (message: { data: string }) => void;
vi.mock('partysocket/react', () => ({
  usePartySocket: (options: { onMessage: typeof onMessage }) =>
    void (onMessage = options.onMessage),
}));
let folder: string;
vi.mock('react-router', () => ({ useParams: () => ({ folder }) }));
vi.mock('@/hooks/use-labels-search', () => {
  const labels: string[] = [];
  return { default: () => ({ labels }) };
});
vi.mock('@/lib/auth-client', () => ({ useSession: () => ({}), signOut: vi.fn() }));

const UNIFIED = 'every mailbox';
const PAGE = 20;
const PAGE_MS = 400;
/** The mailbox on the server: arrival times, newest first. */
let box: number[];
/** Calls the server never answers. */
let silent: Set<string>;
/** Every list page the app asked for; '' is the first page, so one reload. */
let asked: string[];
let root: Root,
  rows: string[],
  pages: number,
  wanted: number,
  loadNext: () => void,
  render: () => void;

const answer = (path: string, cursor: string) => {
  if (path === 'connections.getDefault') return { id: 'mailbox' };
  if (path !== 'mail.listThreads' && path !== 'mail.listUnifiedInbox') return {};
  asked.push(cursor);
  const older = cursor ? box.filter((at) => at < Number(cursor)) : box;
  const page = older.slice(0, PAGE);
  return {
    threads: page.map((at) => ({ id: String(at), summary: null })),
    nextPageToken: older.length > PAGE ? String(page.at(-1)) : null,
  };
};
const trpcClient = createTRPCClient<AppRouter>({
  links: [
    () =>
      ({ op }) =>
        observable((observer) => {
          // Read when asked, received later: what changes in between is not in the answer.
          const data = answer(op.path, (op.input as { cursor?: string } | undefined)?.cursor ?? '');
          if (silent.has(op.path)) return;
          setTimeout(() => {
            observer.next({ result: { data } });
            observer.complete();
          }, PAGE_MS);
        }),
  ],
});

/** A mail list, as far as loading goes: another page whenever fewer rows than `wanted` are there. */
const useList = (list: { id: string }[], loaded: number | undefined, loadMore: () => unknown) => {
  rows = list.map((thread) => thread.id);
  pages = loaded ?? 0;
  loadNext = () => {
    if (list.length < wanted) void loadMore();
  };
  useEffect(loadNext);
  return null;
};
const Folder = () => {
  const [query, threads, , loadMore] = useThreads();
  useQuery(useTRPC().mail.count.queryOptions());
  return useList(threads, query.data?.pages.length, loadMore);
};
const Unified = () => {
  const { query, threads, loadMore } = useUnifiedInbox();
  return useList(threads, query.data?.pages.length, loadMore);
};

const scrollTo = (row: number) => {
  wanted = row;
  loadNext();
};
const open = (name: string) => {
  folder = name;
  return act(render);
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const push = (type: IncomingMessageType) =>
  onMessage({ data: JSON.stringify({ type, threadId: 'any', folder: 'inbox' }) });
const reloads = () => asked.filter((cursor) => !cursor).length;

const { Mail_Get, Mail_List } = IncomingMessageType;

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  box = Array.from({ length: 1000 }, (_, i) => 10_000 - i);
  [asked, rows, wanted, folder, silent] = [[], [], 100, 'inbox', new Set()];
  root = createRoot(document.createElement('div'));
  const queryClient = makeQueryClient('mailbox');
  render = () =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          TRPCProvider,
          { trpcClient, queryClient } as never,
          createElement(NotificationProvider),
          createElement(folder === UNIFIED ? Unified : Folder),
        ),
      ),
    );
  await act(render);
  await wait(20_000);
  expect([rows.length, pages]).toEqual([100, 5]);
  asked = [];
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each([Mail_Get, Mail_List])('%s keeps the page that is loading', async (type) => {
  scrollTo(120);
  await wait(PAGE_MS / 2);
  push(type);
  await wait(PAGE_MS / 2 + 50);
  expect(rows.length).toBe(120);
});

it('asks for a page once, however often the scrolling asks', async () => {
  scrollTo(120);
  scrollTo(121);
  await wait(PAGE_MS / 2);
  expect(asked).toEqual(['9901']);
});

it.each([Mail_Get, Mail_List])('many %s give one reload after the running one', async (type) => {
  push(type);
  for (let i = 0; i < 15; i++) {
    await wait(100);
    push(type);
  }
  await wait(60_000);
  expect(reloads()).toBe(2);
  expect(asked.length).toBe(10);
});

it('shows a change that arrives while the list reloads', async () => {
  push(Mail_Get);
  await wait(PAGE_MS / 2);
  box.unshift(10_001);
  push(Mail_List);
  await wait(60_000);
  expect(rows[0]).toBe('10001');
});

it.each(['mail.count', 'mail.listThreads'])(
  'goes on refreshing after %s got no answer',
  async (path) => {
    silent.add(path);
    push(Mail_Get);
    await wait(PAGE_MS);
    silent.clear();
    box.unshift(10_001);
    push(Mail_Get);
    await wait(70_000);
    expect(rows[0]).toBe('10001');
  },
);

it('goes on refreshing after the connection was gone', async () => {
  onlineManager.setOnline(false);
  push(Mail_Get);
  await wait(10_000);
  onlineManager.setOnline(true);
  box.unshift(10_001);
  push(Mail_Get);
  await wait(10_000);
  expect(rows[0]).toBe('10001');
});

it.each([
  ['Gmail: one conversation a second', 'inbox', 1000, 1],
  ['IMAP and Outlook: 50 at a time, then the whole list', 'inbox', 100, 50],
  ['every mailbox in one list', UNIFIED, 1000, 1],
])('keeps loading while old mail comes in, %s', async (_, name, every, perPass) => {
  await open(name);
  await wait(20_000);
  let [old, longest, short] = [9000, 0, 0];
  for (let ms = 0, sent = 0; ms < 60_000; ms += 100) {
    // A thumb that never stops: 600 px a second over rows of 65 px, and 20 rows ahead.
    const seen = 100 + (ms * 0.6) / 65;
    scrollTo(seen + 20);
    if (ms % every === 0) {
      box.push(old--);
      push(Mail_Get);
      if (++sent % perPass === 0 && perPass > 1) push(Mail_List);
    }
    await wait(100);
    short = rows.length < seen ? short + 100 : 0;
    longest = Math.max(longest, short);
  }
  await wait(120_000);
  expect(rows).toEqual(box.slice(0, rows.length).map(String));
  expect(longest).toBeLessThan(3000);
});

it('refreshes a deep list as soon as the scrolling rests', async () => {
  box.unshift(10_001);
  push(Mail_Get);
  for (let ms = 0; ms < 30_000; ms += 100) {
    scrollTo(120 + (ms * 0.6) / 65);
    await wait(100);
  }
  // One read of every loaded page, and the pause a push can fall into.
  await wait(pages * PAGE_MS + 2500);
  expect(rows[0]).toBe('10001');
});

it('refreshes a list that is scrolled without a stop once it ends', async () => {
  box.splice(300);
  box.unshift(10_001);
  push(Mail_Get);
  for (let ms = 0; ms < 60_000; ms += 100) {
    scrollTo(120 + (ms * 0.6) / 65);
    await wait(100);
  }
  expect(rows).toEqual(box.map(String));
});

it.each(['the first page', 'the next page', 'a refresh'])(
  'comes back after leaving in the middle of %s',
  async (what) => {
    if (what === 'the first page') await open('sent');
    if (what === 'the next page') scrollTo(120);
    if (what === 'a refresh') push(Mail_Get);
    await wait(PAGE_MS / 2);
    const [left, back] = [folder, folder === 'inbox' ? 'sent' : 'inbox'];
    await open(back);
    box.unshift(10_001);
    push(Mail_Get);
    await wait(10_000);
    await open(left);
    await wait(20_000);
    expect(rows).toEqual(box.slice(0, rows.length).map(String));
    expect(rows.length).toBeGreaterThanOrEqual(100);
  },
);
