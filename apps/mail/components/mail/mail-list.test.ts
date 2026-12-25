// @vitest-environment happy-dom
import { makeQueryClient, TRPCProvider } from '@/providers/query-provider';
import { QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { MemoryRouter, Route, Routes } from 'react-router';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@zero/server/trpc';
import { afterEach, expect, it, vi } from 'vitest';
import { createTRPCClient } from '@trpc/client';
import { createRoot } from 'react-dom/client';
import { act, createElement } from 'react';
import { m } from '@/paraglide/messages';
import { MailList } from './mail-list';

vi.mock('@/lib/auth-client', () => ({ useSession: () => ({ data: { user: { id: 'me' } } }) }));
vi.mock('@/hooks/use-optimistic-actions', () => ({ useOptimisticActions: () => ({}) }));
vi.mock('../context/command-palette-context', () => ({
  useCommandPalette: () => ({ activeFilters: [] }),
}));
afterEach(() => vi.unstubAllGlobals());

/** The inbox of a mailbox with no emails in it, at this point of its first import. */
const emptyInbox = async (progress: object) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const answers: Record<string, unknown> = {
    'connections.getDefault': { id: 'box' },
    'connections.list': { connections: [], disconnectedIds: [] },
    'categories.defaults': [],
    'mail.listThreads': { threads: [], nextPageToken: null },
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
  };
  const trpcClient = createTRPCClient<AppRouter>({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            observer.next({ result: { data: answers[op.path] ?? null } });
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
          createElement(
            NuqsTestingAdapter,
            null,
            createElement(
              MemoryRouter,
              { initialEntries: ['/inbox'] },
              createElement(
                Routes,
                null,
                createElement(Route, { path: '/:folder', element: createElement(MailList) }),
              ),
            ),
          ),
        ),
      ),
    );
  });
  await act(() => new Promise((done) => setTimeout(done, 50)));
  const seen = {
    grey: element.querySelectorAll('.animate-pulse').length > 0,
    empty: element.textContent?.includes(m['common.mail.inboxEmpty']()),
  };
  await act(() => root.unmount());
  return seen;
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
