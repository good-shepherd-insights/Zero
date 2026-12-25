// @vitest-environment happy-dom
import { makeQueryClient, TRPCProvider } from '@/providers/query-provider';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { QueryClientProvider } from '@tanstack/react-query';
import { createRoot, type Root } from 'react-dom/client';
import { observable } from '@trpc/server/observable';
import type { AppRouter } from '@zero/server/trpc';
import { createTRPCClient } from '@trpc/client';
import { NotificationProvider } from './party';
import { act, createElement } from 'react';

vi.mock('@/lib/auth-client', () => ({ useSession: () => ({}), signOut: vi.fn() }));

const OUTAGE_MS = 10 * 60_000;
/** When the tab tried to connect, in ms, and how many of those tries were answered. */
let tries: number[], opened: number;
let start: number;
let root: Root;

/** The server: refuses until the outage is over. The reconnecting itself is the real library's. */
class Server extends EventTarget {
  static CONNECTING = 0;
  static OPEN = 1;
  readyState = 0;
  constructor() {
    super();
    const at = Date.now() - start;
    tries.push(at);
    setTimeout(() => {
      const up = at >= OUTAGE_MS;
      this.readyState = up ? 1 : 3;
      if (up) opened++;
      this.dispatchEvent(new Event(up ? 'open' : 'error'));
    });
  }
  close() {
    this.readyState = 3;
  }
}

const trpcClient = createTRPCClient<AppRouter>({
  links: [
    () => () =>
      observable((observer) => {
        observer.next({ result: { data: { id: 'mailbox' } } });
        observer.complete();
      }),
  ],
});

/** Opens a tab whose random number is `random` and leaves it alone until after the outage. */
const sitThrough = async (random: number) => {
  vi.spyOn(Math, 'random').mockReturnValue(random);
  [tries, opened, start] = [[], 0, Date.now()];
  const queryClient = makeQueryClient('mailbox');
  root = createRoot(document.createElement('div'));
  await act(() =>
    root.render(
      createElement(
        QueryClientProvider,
        { client: queryClient },
        createElement(
          TRPCProvider,
          { trpcClient, queryClient } as never,
          createElement(NotificationProvider),
        ),
      ),
    ),
  );
  // The mailbox loads, and only then does the tab connect.
  await act(() => vi.advanceTimersByTimeAsync(10));
  await act(() => vi.advanceTimersByTimeAsync(OUTAGE_MS + 5 * 60_000));
  await act(() => root.unmount());
  return tries;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('WebSocket', Server);
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('connects again after a long outage, with waits of at most a minute', async () => {
  await sitThrough(0.5);
  expect(opened).toBe(1);
  const waits = tries.slice(1).map((at, i) => at - tries[i]!);
  expect(waits[0]).toBeGreaterThanOrEqual(3000);
  // Waits only grow: never a burst of tries.
  expect(waits).toEqual([...waits].sort((a, b) => a - b));
  expect(waits.at(-1)).toBeLessThan(61_000);
});

it('spreads the tabs, which would otherwise all come back in the same second', async () => {
  const [one, other] = [await sitThrough(0), await sitThrough(0.9)];
  expect(other[1]! - one[1]!).toBeGreaterThan(2000);
});
