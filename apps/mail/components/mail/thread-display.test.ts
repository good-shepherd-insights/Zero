// @vitest-environment happy-dom
import { act, createElement as h, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useOpenThread } from '@/hooks/use-composer-address';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { createRoot, type Root } from 'react-dom/client';
import { ThreadDisplay } from './thread-display';

vi.mock('react-router', async (original) => ({
  ...(await original<object>()),
  useParams: () => ({ folder: 'inbox' }),
}));
/** Both emails are loaded already, as the row under the pointer is. */
vi.mock('@/hooks/use-threads', () => ({
  useThreads: () => [{}, [{ id: 'a' }, { id: 'b' }]],
  useThread: (id: string) => ({
    data: { messages: [{ id: `${id}-last` }], latest: { id: `${id}-last` } },
    drafts: [],
  }),
}));
vi.mock('./thread-draft-card', () => ({
  useThreadDraftTimeline: () => ({ draftsByAnchor: new Map() }),
  ThreadDraftCard: () => null,
  /** Takes its text when it starts, as the real one does. */
  loadReplyComposer: async () => ({
    default: ({ messageId }: { messageId: string }) => {
      const [text] = useState(`written to ${messageId}`);
      return h('p', { id: 'composer' }, text);
    },
  }),
}));
const none = vi.hoisted(() => () => null);
vi.mock('./mail-display', () => ({ default: none }));
vi.mock('./note-panel', () => ({ NotesPanel: none }));
vi.mock('../ai-sharing', () => ({ ThreadShareChip: none, ThreadShareItem: none }));
vi.mock('../ai-memory', () => ({ RememberButton: none }));
vi.mock('@/components/ui/ai-sidebar', () => ({ useAISidebar: () => ({}) }));
vi.mock('@/hooks/use-print-messages', () => ({ usePrintMessages: () => ({}) }));
vi.mock('@/hooks/use-ai-enabled', () => ({ useAiEnabled: () => false }));
vi.mock('@/hooks/use-animations', () => ({ useAnimations: () => false }));
vi.mock('@/hooks/use-email-aliases', () => ({ useEmailAliases: () => ({}) }));
vi.mock('@/hooks/use-optimistic-actions', () => ({ useOptimisticActions: () => ({}) }));
vi.mock('@/components/mail/optimistic-thread-state', () => ({
  useOptimisticThreadState: () => ({}),
}));
vi.mock('@/providers/query-provider', () => ({
  useTRPC: () => ({ mail: { toggleImportant: { mutationOptions: () => ({}) } } }),
}));
vi.mock('@tanstack/react-query', async (original) => ({
  ...(await original<object>()),
  useMutation: () => ({}),
}));

let page: HTMLElement, root: Root, openThread: ReturnType<typeof useOpenThread>;
const Opener = () => ((openThread = useOpenThread()), null);
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  Element.prototype.scrollIntoView = vi.fn();
  page = document.body.appendChild(document.createElement('div'));
  root = createRoot(page);
});
afterEach(async () => {
  await act(() => root.unmount());
  page.remove();
});

it('a reply to another email starts anew, without the words of the one before it', async () => {
  const address = '?threadId=a&mode=reply&activeReplyId=a-last&draftId=d';
  const App = ({ children }: { children: ReactNode }) =>
    h(NuqsTestingAdapter, { searchParams: address, children });
  await act(() => root.render(h(App, null, h(Opener), h(ThreadDisplay))));
  await settled();
  expect(page.querySelector('#composer')!.textContent).toBe('written to a-last');
  await act(() => openThread('b', { mode: 'reply', activeReplyId: 'b-last' }));
  await settled();
  expect(page.querySelector('#composer')!.textContent).toBe('written to b-last');
});
