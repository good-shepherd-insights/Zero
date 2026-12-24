// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRoot, type Root } from 'react-dom/client';
import { useLoadMore } from './use-load-more';
import { act, createElement } from 'react';

/** Rows the screen has room for; 0 when the list is hidden. */
let fits: number, scroll: () => void, measured: () => void, root: Root;
const state = { isError: false, isFetchingNextPage: false, hasNextPage: true };
const loadMore = vi.fn();

const List = ({ query, count }: { query: typeof state; count: number }) => {
  const list = { current: { findEndIndex: () => Math.min(fits, count) - 1 } };
  const area = { current: document.body };
  scroll = useLoadMore({ query, count, ahead: 10, loadMore, list: list as never, area });
  return null;
};
/** Draws the list and says how often it asked for a page. */
const asks = async (count: number, change: Partial<typeof state> = {}) => {
  loadMore.mockClear();
  await act(() => root.render(createElement(List, { query: { ...state, ...change }, count })));
  return loadMore.mock.calls.length;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(report: (entries: object[]) => void) {
        measured = () => report([{ contentRect: { height: fits * 56 } }]);
      }
      observe = () => measured();
      disconnect = () => {};
    },
  );
  root = createRoot(document.createElement('div'));
  fits = 25;
});
afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
});

it('fills a tall screen page by page, and stops', async () => {
  expect(await asks(20)).toBe(1);
  expect(await asks(20, { isFetchingNextPage: true })).toBe(0);
  expect(await asks(40)).toBe(0);
  expect(await asks(20, { hasNextPage: false })).toBe(0);
});

it('asks when the screen grows, not while the list is hidden', async () => {
  fits = 0;
  expect(await asks(20)).toBe(0);
  fits = 25;
  measured();
  expect(loadMore).toHaveBeenCalledOnce();
});

it('after a failure only a scroll or a refresh that works asks again', async () => {
  expect(await asks(20, { isError: true })).toBe(0);
  scroll();
  expect(loadMore).toHaveBeenCalledOnce();
  expect(await asks(20)).toBe(1);
});
