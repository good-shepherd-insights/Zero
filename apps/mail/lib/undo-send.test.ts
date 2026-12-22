import { afterEach, expect, it, vi } from 'vitest';

vi.mock('sonner', () => ({
  toast: Object.assign(vi.fn(), { loading: vi.fn(), success: vi.fn(), error: vi.fn() }),
}));
vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn() });
const { sendWithUndo } = await import('./undo-send');

afterEach(() => vi.useRealTimers());

it("waits the person's undo time before sending", async () => {
  vi.useFakeTimers();
  const send = vi.fn(async () => {});
  sendWithUndo({ send, reopen: vi.fn(), undoSeconds: 20 });
  await vi.advanceTimersByTimeAsync(19_999);
  expect(send).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(send).toHaveBeenCalledOnce();
});
