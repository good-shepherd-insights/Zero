// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query';
import type { AppRouter } from '@zero/server/trpc';
import { createTRPCClient } from '@trpc/client';
import { useDraftsChanged } from './use-drafts';
import { createRoot } from 'react-dom/client';
import { act, createElement } from 'react';
import { expect, it, vi } from 'vitest';

const queryClient = new QueryClient();
const client = createTRPCClient<AppRouter>({ links: [] });
const trpc = createTRPCOptionsProxy<AppRouter>({ client, queryClient });
vi.mock('@/providers/query-provider', () => ({ useTRPC: () => trpc }));
vi.mock('@/lib/auth-client', () => ({ useSession: () => ({}) }));

it('asks again for the Drafts folder, the count and the conversation, and nothing else', async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  const shown = {
    folder: trpc.mail.listThreads.infiniteQueryKey({ folder: 'draft' }),
    count: trpc.mail.count.queryKey(),
    conversation: trpc.mail.get.queryKey({ id: 't1' }),
    itsDrafts: trpc.drafts.forThread.queryKey({ threadId: 't1' }),
    // The discarded draft itself: the server no longer has it.
    draft: trpc.drafts.get.queryKey({ id: 'd1' }),
    settings: trpc.settings.get.queryKey(),
  };
  for (const key of Object.values(shown)) queryClient.setQueryData<unknown>(key, {});
  let draftsChanged: ReturnType<typeof useDraftsChanged>;
  const Page = () => {
    draftsChanged = useDraftsChanged();
    return null;
  };
  const page = createElement(QueryClientProvider, { client: queryClient }, createElement(Page));
  act(() => createRoot(document.createElement('div')).render(page));
  await draftsChanged!();

  const asked = Object.entries(shown).filter(
    ([, key]) => queryClient.getQueryState(key)?.isInvalidated,
  );
  expect(asked.map(([name]) => name)).toEqual(['folder', 'count', 'conversation', 'itsDrafts']);
});
