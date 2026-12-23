import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClient } from '@tanstack/react-query';
import { toast } from 'sonner';

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { loading: vi.fn(), success: vi.fn(), error: vi.fn() }),
}));
const page = new EventTarget();
vi.stubGlobal('window', page);
/** Whether leaving the page now asks first. */
const asksToStay = () => !page.dispatchEvent(new Event('beforeunload', { cancelable: true }));
const store = new Map<string, string>();
vi.stubGlobal('sessionStorage', {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => store.set(key, value),
});
const { followMailbox, mailboxHeader } = await import('./tab-mailbox');
const { offerAgain, sendWithUndo } = await import('./undo-send');

const client = new QueryClient();
followMailbox(client);
const serverSays = (id: string) => client.setQueryData([['connections', 'getDefault']], { id });
const switchTo = (connectionId: string, ask = async (_: { connectionId: string }) => {}) =>
  client
    .getMutationCache()
    .build(client, { mutationKey: [['connections', 'setDefault']], mutationFn: ask })
    .execute({ connectionId });
const press = (button: unknown) => (button as { onClick: () => void }).onClick();

/** The mailbox each email named; a request reads it a tick after it is asked for. */
let requests: unknown[] = [];
const keep = () => {
  const reopen = vi.fn();
  const send = async () => {
    await new Promise((done) => setTimeout(done));
    requests.push(mailboxHeader()['X-Mailbox-Id']);
  };
  sendWithUndo({ send, reopen, undoSeconds: 20 });
  const undo = vi.mocked(toast).mock.lastCall![1]!.action;
  return { reopen, undo: () => press(undo) };
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  requests = [];
  serverSays('shop');
});
afterEach(() => vi.useRealTimers());

it("waits the person's undo time before sending", async () => {
  keep();
  await vi.advanceTimersByTimeAsync(19_999);
  expect(requests).toEqual([]);
  await vi.advanceTimersByTimeAsync(2);
  expect(requests).toEqual(['shop']);
});

it('a switch sends what waits, in the mailbox that has its draft, once', async () => {
  const undone = keep();
  undone.undo();
  const sent = keep();
  const switched = switchTo('home');
  await vi.advanceTimersByTimeAsync(1);
  await switched;
  expect(mailboxHeader()).toEqual({ 'X-Mailbox-Id': 'home' });
  sent.undo(); // too late
  await vi.advanceTimersByTimeAsync(20_000);
  expect(requests).toEqual(['shop']);
  expect(undone.reopen).toHaveBeenCalledOnce();
  expect(sent.reopen).not.toHaveBeenCalled();
});

it.each([
  ['its mailbox is gone', async (write: () => void) => (write(), serverSays('home'))],
  ['a switch was already on its way', (write: () => void) => switchTo('home', async () => write())],
])('is not sent when %s, but offered again', async (_, move) => {
  let email: ReturnType<typeof keep>;
  await move(() => (email = keep()));
  await vi.advanceTimersByTimeAsync(20_000);
  expect(requests).toEqual([]);
  expect(toast.error).toHaveBeenCalledExactlyOnceWith(
    'Failed to send email. Please try again.',
    expect.objectContaining({ duration: Infinity }),
  );
  press(vi.mocked(toast.error).mock.lastCall![1]!.action);
  expect(email!.reopen).toHaveBeenCalledOnce();
});

it('asks before the page is left, until the email is sent, taken back, or its error is done with', async () => {
  expect(asksToStay()).toBe(false);
  keep();
  expect(asksToStay()).toBe(true);
  await vi.advanceTimersByTimeAsync(20_001);
  expect(asksToStay()).toBe(false);
  keep().undo();
  expect(asksToStay()).toBe(false);

  vi.spyOn(console, 'error').mockImplementation(() => {});
  const fail = () => Promise.reject(new Error('offline'));
  sendWithUndo({ send: fail, reopen: vi.fn(), undoSeconds: 0 });
  sendWithUndo({ send: fail, reopen: vi.fn(), undoSeconds: 0 });
  await vi.advanceTimersByTimeAsync(1);
  const [first, second] = vi.mocked(toast.error).mock.calls.map(([, options]) => options!);
  press(first!.action);
  first!.onDismiss!({} as never); // its toast closes too
  expect(asksToStay()).toBe(true);
  second!.onDismiss!({} as never);
  expect(asksToStay()).toBe(false);
});

it('an email offered again holds the page until it is opened or let go', () => {
  const reopen = vi.fn();
  offerAgain('Failed to save draft', reopen);
  offerAgain('Failed to save draft', reopen);
  const [first, second] = vi.mocked(toast.error).mock.calls.map(([, options]) => options!);
  expect(first).toMatchObject({ duration: Infinity, closeButton: true });
  press(first!.action);
  expect(reopen).toHaveBeenCalledOnce();
  expect(asksToStay()).toBe(true);
  second!.onDismiss!({} as never);
  expect(reopen).toHaveBeenCalledOnce();
  expect(asksToStay()).toBe(false);
});
