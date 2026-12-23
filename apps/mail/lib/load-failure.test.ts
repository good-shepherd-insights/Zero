import { loadFailure, pagesState, retryOnce } from './load-failure';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { describe, expect, it } from 'vitest';

const observe = async (answers: (() => Promise<string>)[]) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const observer = new QueryObserver(client, {
    queryKey: ['page'],
    queryFn: () => answers.shift()!(),
  });
  const unsubscribe = observer.subscribe(() => {});
  await observer.refetch();
  return { observer, unsubscribe };
};

describe('loadFailure', () => {
  it('names a query whose first load failed', async () => {
    const { observer, unsubscribe } = await observe([() => Promise.reject(new Error('down'))]);
    expect(loadFailure([observer.getCurrentResult()])?.error).toEqual(new Error('down'));
    unsubscribe();
  });

  it('keeps the page when a later refetch fails', async () => {
    const { observer, unsubscribe } = await observe([
      () => Promise.resolve('typed form'),
      () => Promise.reject(new Error('down')),
    ]);
    await observer.refetch();
    const result = observer.getCurrentResult();
    expect(result.isError).toBe(true);
    expect(result.data).toBe('typed form');
    expect(loadFailure([result])).toBeUndefined();
    unsubscribe();
  });
});

// The signed-in layout as React runs it: a page that reads the query mounts while `show`, and
// unmounts when it is not. A page mounting with no data asks again (TanStack's retryOnMount).
const runLayout = async (answers: (() => Error | string)[]) => {
  let asked = 0;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const options = {
    queryKey: ['settings'],
    retry: retryOnce,
    staleTime: Infinity, // as settings: a page mounting with data doesn't ask again
    retryDelay: 1,
    // Over the network: the answer comes after React has drawn the wait.
    queryFn: () => {
      const answer = (answers[asked++] ?? answers.at(-1)!)();
      return new Promise((done, fail) =>
        setTimeout(() => (answer instanceof Error ? fail(answer) : done(answer)), 5),
      );
    },
  };
  const layout = new QueryObserver(client, options);
  let page: (() => void) | undefined;
  const render = () => {
    const { show } = pagesState([layout.getCurrentResult()]);
    if (show && !page) page = new QueryObserver(client, options).subscribe(() => {});
    if (!show && page) page = (page(), undefined);
  };
  // React commits after the notification, never inside it.
  const stop = layout.subscribe(() => setTimeout(render));
  await new Promise((done) => setTimeout(done, 200));
  stop();
  const shown = !!page;
  page?.();
  return { asked, shown, state: pagesState([layout.getCurrentResult()]) };
};

const down = () => new Error('down');
const status = (httpStatus: number) => () =>
  TRPCClientError.from({ error: { code: -32600, message: 'no', data: { httpStatus } } });

describe('pagesState', () => {
  it('asks twice, then shows Try again, when a read the pages need keeps failing', async () => {
    const { asked, shown, state } = await runLayout([down]);
    expect(asked).toBe(2);
    expect(shown).toBe(false);
    expect(state.failed?.error).toEqual(new Error('down'));
  });

  it('shows the pages by itself after one dropped request', async () => {
    const { asked, shown } = await runLayout([down, () => 'settings']);
    expect(asked).toBe(2);
    expect(shown).toBe(true);
  });

  it('asks once on an expired login or a rate limit', async () => {
    expect((await runLayout([status(401)])).asked).toBe(1);
    expect((await runLayout([status(429)])).asked).toBe(1);
  });
});
