// @vitest-environment happy-dom
import { makeQueryClient, TRPCProvider } from '@/providers/query-provider';
import { createTRPCClient, TRPCClientError } from '@trpc/client';
import { act, createElement, type ComponentType } from 'react';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { MemoryRouter, Route, Routes } from 'react-router';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@zero/server/trpc';
import { afterEach, expect, it, vi } from 'vitest';
import { ThreadDisplay } from './thread-display';
import { createRoot } from 'react-dom/client';
import { m } from '@/paraglide/messages';
import { MailList } from './mail-list';

vi.mock('@/lib/auth-client', () => ({ useSession: () => ({ data: { user: { id: 'me' } } }) }));
vi.mock('@/hooks/use-optimistic-actions', () => ({ useOptimisticActions: () => ({}) }));
vi.mock('../context/command-palette-context', () => ({
  useCommandPalette: () => ({ activeFilters: [] }),
}));
afterEach(() => vi.unstubAllGlobals());

/** One part of the inbox page, with these answers from the server; an Error is a failed request. */
const show = async (part: ComponentType, change: Record<string, unknown>, searchParams = '') => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const asked: string[] = [];
  const answers: Record<string, unknown> = {
    'connections.getDefault': { id: 'box' },
    'connections.list': { connections: [], disconnectedIds: [] },
    'categories.defaults': [],
    'mail.listThreads': { threads: [], nextPageToken: null },
    ...change,
  };
  const trpcClient = createTRPCClient<AppRouter>({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            asked.push(op.path);
            const answer = answers[op.path] ?? null;
            if (answer instanceof Error) return observer.error(TRPCClientError.from(answer));
            observer.next({ result: { data: answer } });
            observer.complete();
          }),
    ],
  });
  const queryClient = makeQueryClient(null);
  const element = document.createElement('div');
  const root = createRoot(element);
  await act(async () => {
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          TRPCProvider,
          { trpcClient, queryClient } as never,
          createElement(NuqsTestingAdapter, {
            searchParams,
            children: createElement(
              MemoryRouter,
              { initialEntries: ['/inbox'] },
              createElement(
                Routes,
                null,
                createElement(Route, { path: '/:folder', element: createElement(part) }),
              ),
            ),
          }),
        ),
      ),
    );
  });
  await act(() => new Promise((done) => setTimeout(done, 50)));
  const grey = element.querySelectorAll('.animate-pulse').length > 0;
  const text = element.textContent ?? '';
  await act(() => root.unmount());
  return { grey, text, asked };
};

/** The inbox of a mailbox with no emails in it, at this point of its first import. */
const emptyInbox = async (progress: object) => {
  const { grey, text } = await show(MailList, {
    'mail.syncStatus': {
      imported: false,
      reconciling: true,
      remainingThreads: 0,
      paused: false,
      reason: null,
      retryAt: 0,
      backfillResumeAt: 0,
      quota: null,
      ...progress,
    },
  });
  return { grey, empty: text.includes(m['common.mail.inboxEmpty']()) };
};

it('shows grey rows only until the first email could be here, not for an inbox that is empty', async () => {
  expect(await emptyInbox({ importedThreads: 0 })).toEqual({ grey: true, empty: false });
  expect(await emptyInbox({ importedThreads: 1240 })).toEqual({ grey: false, empty: true });
  const paused = { backfillResumeAt: Date.now() + 3_600_000 };
  expect(await emptyInbox({ importedThreads: 0, ...paused })).toEqual({ grey: true, empty: false });
  expect(await emptyInbox({ importedThreads: 1240, ...paused })).toEqual({
    grey: false,
    empty: true,
  });
});

it('an email that fails keeps its subject and sender, and is asked for once, without its AI summary', async () => {
  const latest = {
    id: 'm1',
    threadId: 't1',
    subject: 'Heat pump quote',
    sender: { name: 'Jordan Ellis', email: 'jordan@example.com' },
    to: [],
    tags: [],
    receivedOn: '2026-12-23T16:05:00Z',
  };
  const open = (email: unknown) =>
    show(
      ThreadDisplay,
      {
        'mail.listThreads': {
          threads: [{ id: 't1', historyId: null, summary: { latest, labels: [] } }],
          nextPageToken: null,
        },
        'mail.get': email,
        'notes.list': { notes: [] },
        'settings.get': { settings: { ai: { disabled: false } } },
      },
      'threadId=t1',
    );
  const { text, asked } = await open(new Error('Failed'));
  expect(text).toContain('Heat pump quote');
  expect(text).toContain('Jordan Ellis');
  expect(text).toContain(m['common.mail.emailNotOpened']());
  expect(asked.filter((path) => path === 'mail.get')).toHaveLength(1);
  expect(asked).not.toContain('brain.generateSummary');

  const opened = await open({ messages: [latest], latest, totalReplies: 1, labels: [] });
  expect(opened.asked).toContain('brain.generateSummary');
});
