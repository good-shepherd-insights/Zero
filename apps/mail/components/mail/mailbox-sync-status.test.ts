// @vitest-environment happy-dom
import { makeQueryClient, TRPCProvider } from '@/providers/query-provider';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { MailboxSyncStatus } from './mailbox-sync-status';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@zero/server/trpc';
import { afterEach, expect, it, vi } from 'vitest';
import { createTRPCClient } from '@trpc/client';
import { createRoot } from 'react-dom/client';
import { act, createElement } from 'react';

afterEach(() => vi.unstubAllGlobals());

/** The line as one browser sees it while the mailbox reports each progress in turn. */
async function watch() {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  let progress = {};
  let disconnectedIds: string[] = [];
  const trpcClient = createTRPCClient<AppRouter>({
    links: [
      () =>
        ({ op }) =>
          observable((observer) => {
            const answers: Record<string, unknown> = {
              'connections.getDefault': {
                id: 'box',
                providerId: 'any',
                email: 'jordan@example.com',
                capabilities: { reconnect: 'oauth' },
              },
              'connections.list': { connections: [], disconnectedIds },
              'mail.syncStatus': progress,
            };
            observer.next({ result: { data: answers[op.path] } });
            observer.complete();
          }),
    ],
  });
  const queryClient = makeQueryClient(null);
  const element = document.createElement('div');
  const root = createRoot(element);
  let go: ReturnType<typeof useNavigate>;
  const Page = () => {
    go = useNavigate();
    return createElement(MailboxSyncStatus);
  };
  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          TRPCProvider,
          { trpcClient, queryClient } as never,
          createElement(
            MemoryRouter,
            { initialEntries: ['/inbox'] },
            createElement(
              Routes,
              null,
              createElement(Route, { path: '/:folder', element: createElement(Page) }),
            ),
          ),
        ),
      ),
    ),
  );
  return {
    element,
    open: (folder: string) => act(async () => void go(`/${folder}`)),
    report: (change: object, signedOut = false) => {
      progress = {
        imported: false,
        importedThreads: 6310,
        remainingThreads: 18506,
        reconciling: false,
        paused: false,
        reason: null,
        retryAt: 0,
        backfillResumeAt: 0,
        quota: null,
        ...change,
      };
      disconnectedIds = signedOut ? ['box'] : [];
      return act(async () => {
        await queryClient.invalidateQueries();
        await new Promise((done) => setTimeout(done, 20));
      });
    },
  };
}
const allIn = { imported: true, importedThreads: 24816, remainingThreads: 0 };

it('says all mail is here once, until another folder opens', async () => {
  const { element, open, report } = await watch();
  await report({});
  expect(element.textContent).toBe('Older mail is coming in6,310 of 24,816 in');
  await report(allIn);
  expect(element.textContent).toBe('All your mail is here24,816 conversations');
  await open('sent');
  expect(element.textContent).toBe('');
  await open('inbox');
  expect(element.textContent).toBe('');
});

it('says nothing about a mailbox whose mail was here before', async () => {
  const { element, report } = await watch();
  await report(allIn);
  expect(element.textContent).toBe('');
});

it('asks to sign in again in place of the line', async () => {
  const { element, report } = await watch();
  await report({}, true);
  expect(element.textContent).not.toContain('Older mail');
  expect(element.querySelector('a')?.getAttribute('href')).toBe(
    '/login/reconnect?provider=any&loginHint=jordan%40example.com&email=jordan%40example.com',
  );
});

it('starts a stopped mailbox again on request, and has no button once it was refused again', async () => {
  const { element, report } = await watch();
  const refused = { paused: true, reason: 'permanent_403', refusals: 1 };
  await report(refused);
  expect(element.textContent).toBe('Mail stopped coming in. Everything here stays.Start again');
  await act(async () => element.querySelector('button')!.click());
  await report({});
  expect(element.textContent).toBe('Mail is coming in again6,310 of 24,816 in');
  await report({ ...refused, refusals: 2 });
  expect(element.textContent).toBe(
    'Your mail provider refused again. This app keeps trying by itself. Everything here stays.',
  );
  expect(element.querySelector('button')).toBeNull();
});
