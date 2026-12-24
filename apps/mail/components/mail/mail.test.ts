// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useSearchValue } from '@/hooks/use-search-value';
import { createRoot, type Root } from 'react-dom/client';
import SelectAllCheckbox from './select-all-checkbox';
import { act, createElement } from 'react';
import { useMail } from './use-mail';
import { MailLayout } from './mail';
import { toast } from 'sonner';

let folder: string, labels: string | null, connection: { id: string } | undefined;
vi.mock('react-router', async (original) => ({
  ...(await original<object>()),
  useParams: () => ({ folder }),
  useNavigate: () => vi.fn(),
}));
vi.mock('@/hooks/use-connections', () => ({ useActiveConnection: () => ({ data: connection }) }));
vi.mock('@/hooks/use-labels', () => ({ useLabels: () => ({}) }));
vi.mock('@/hooks/use-ai-enabled', () => ({ useAiEnabled: () => false }));
vi.mock('@/lib/mail-layouts', () => ({ useMailLayout: () => ({}) }));
vi.mock('@/lib/auth-client', () => ({ useSession: () => ({ data: { user: { id: 'me' } } }) }));
vi.mock('nuqs', async (original) => ({
  ...(await original<object>()),
  useQueryState: (key: string) => [key === 'labels' ? labels : null, vi.fn()],
}));
vi.mock('react-hotkeys-hook', async (original) => ({
  ...(await original<object>()),
  useHotkeysContext: () => ({ enableScope: vi.fn(), disableScope: vi.fn() }),
}));
vi.mock('../context/command-palette-context', () => ({
  useCommandPalette: () => ({ activeFilters: [] }),
}));
const shown = [{ id: 'a' }, { id: 'b' }];
vi.mock('@/hooks/use-threads', async (original) => ({
  ...(await original<object>()),
  useThreads: () => [{}, shown],
}));
/** What "Select all conversations" asks for, and the answer, given when a test says so. */
const { ask, answer } = vi.hoisted(() => {
  let give: (page: unknown) => void;
  return {
    ask: vi.fn((_: unknown) => new Promise((resolve) => (give = resolve))),
    answer: () => give({ threads: [{ id: 'a' }, { id: 'b' }, { id: 'c' }], nextPageToken: null }),
  };
});
vi.mock('@/providers/query-provider', () => ({
  trpcClient: { mail: { listThreads: { query: ask } } },
}));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), { dismiss: vi.fn(), error: vi.fn() }) }));
// What the layout holds is not needed to see what stays selected.
const none = vi.hoisted(() => () => null);
vi.mock('@/components/ui/resizable', () => ({
  ResizablePanelGroup: none,
  ResizablePanel: none,
  ResizableHandle: none,
}));
vi.mock('@/components/mail/mail-list', () => ({ MailList: none }));
vi.mock('@/components/mail/mail-home', () => ({ MailHome: none }));
vi.mock('@/components/mail/thread-display', () => ({ ThreadDisplay: none }));
vi.mock('@/components/ui/ai-sidebar', () => ({ default: none }));
vi.mock('../ui/pricing-dialog', () => ({ PricingDialog: none }));

let page: HTMLElement, root: Root, selected: string[], select: (ids: string[]) => void;
let search: (value: string, folder?: string) => void;
/** Reads the selection from outside the layout, so it is seen after the layout has gone too. */
const Selection = () => {
  const [mail, setMail] = useMail();
  selected = mail.bulkSelected;
  select = (bulkSelected) => setMail((previous) => ({ ...previous, bulkSelected }));
  const [, setSearch] = useSearchValue();
  search = (value, folder = '') => setSearch({ value, folder, highlight: '' });
  return null;
};
const show = (layout = true) =>
  act(() =>
    root.render([
      createElement(Selection, { key: 'selection' }),
      layout && createElement(MailLayout, { key: 'layout' }),
      layout && createElement(SelectAllCheckbox, { key: 'all' }),
    ]),
  );

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.spyOn(console, 'log').mockImplementation(() => {});
  folder = 'inbox';
  labels = null;
  connection = { id: 'one' };
  page = document.createElement('div');
  root = createRoot(page);
  await show();
  await act(() => search('is:personal', 'inbox'));
  await act(() => select(['a', 'b']));
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it('the selection stays while the list is the same', async () => {
  connection = { id: 'one' };
  await act(() => search('is:personal', 'inbox'));
  await show();
  expect(selected).toEqual(['a', 'b']);
});

const changes: [string, () => unknown][] = [
  ['another folder', () => (folder = 'sent')],
  // What a switch shows until the new mailbox is known.
  ['another mailbox', () => (connection = undefined)],
  ['another search or category', () => act(() => search('invoice'))],
  ['another label', () => (labels = 'one')],
  ['a page without the list', () => show(false)],
];

it.each(changes)('nothing stays selected after %s', async (_, change) => {
  await change();
  await show();
  expect(selected).toEqual([]);
});

/** Selects the page, then presses "Select all conversations" in its notice. */
const selectAll = async () => {
  await act(() => select([]));
  await act(() => page.querySelector<HTMLElement>('#select-all')!.click());
  const [, notice] = vi.mocked(toast).mock.lastCall!;
  await act(() => void (notice!.action as { onClick: (event: unknown) => void }).onClick(null));
};

it('all conversations are those of the list shown', async () => {
  labels = 'one';
  await show();
  await selectAll();
  expect(ask.mock.lastCall![0]).toMatchObject({ q: 'is:personal', labelIds: ['one'] });
  await act(answer);
  expect(selected).toEqual(['a', 'b', 'c']);
});

it('the category of the inbox is not asked for in another folder', async () => {
  folder = 'sent';
  await show();
  await selectAll();
  expect(ask.mock.lastCall![0]).toMatchObject({ folder: 'sent', q: '' });
});

it.each(changes)(
  'after %s a late answer selects nothing and the notice is gone',
  async (_, change) => {
    await selectAll();
    vi.mocked(toast.dismiss).mockClear();
    await change();
    await show();
    await act(answer);
    expect(selected).toEqual([]);
    expect(toast.dismiss).toHaveBeenCalledWith(vi.mocked(toast).mock.lastCall![1]!.id);
  },
);
