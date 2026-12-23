import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { describe, expect, it } from 'vitest';
import { loadFailure } from './load-failure';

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
