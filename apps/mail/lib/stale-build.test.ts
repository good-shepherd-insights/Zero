import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { reloadForNewBuild } from './stale-build';

let fields: object[];
const reload = vi.fn();
const newPage = () => vi.stubGlobal('window', { location: { reload } });
// root.tsx inlines the function's source into the HTML, where no imports or closures exist.
const inlined = new Function(`return (${reloadForNewBuild})()`);

beforeEach(() => {
  vi.useFakeTimers();
  reload.mockClear();
  fields = [];
  const store = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  vi.stubGlobal('document', { querySelectorAll: () => fields });
  newPage();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('runs from its source text alone: one reload a page, 3 tries a minute', () => {
  expect(inlined()).toBe(true);
  expect(inlined()).toBe(true); // a second failed file on the same page
  vi.advanceTimersByTime(0);
  expect(reload).toHaveBeenCalledTimes(1);

  newPage(); // the reload reached an edge still on the old version
  expect(inlined()).toBe(true);
  vi.advanceTimersByTime(4_999);
  expect(reload).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  expect(reload).toHaveBeenCalledTimes(2);

  newPage();
  expect(inlined()).toBe(true);
  vi.advanceTimersByTime(10_000);
  expect(reload).toHaveBeenCalledTimes(3);

  newPage();
  expect(inlined()).toBe(false); // a broken build: no 4th try within the minute
  vi.advanceTimersByTime(60_000);
  newPage();
  expect(inlined()).toBe(true);
  vi.advanceTimersByTime(0);
  expect(reload).toHaveBeenCalledTimes(4);
});

test('never reloads over text being typed', () => {
  fields = [{ textContent: 'Dear Sam, ' }]; // a composer's editor
  expect(reloadForNewBuild()).toBe(false);
  fields = [{ value: 'Quarterly', textContent: '' }]; // a subject
  expect(reloadForNewBuild()).toBe(false);
  fields = [{ textContent: ' ' }, { value: '', textContent: '' }]; // empty fields don't count
  expect(reloadForNewBuild()).toBe(true);
  vi.advanceTimersByTime(0);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('typing that starts while a reload waits stops it, and a later failure tries again', () => {
  sessionStorage.setItem('chunkReloads', JSON.stringify([Date.now()])); // the 2nd try waits 5s
  expect(reloadForNewBuild()).toBe(true);
  fields = [{ textContent: 'Hi' }];
  vi.advanceTimersByTime(5_000);
  expect(reload).not.toHaveBeenCalled();
  expect(reloadForNewBuild()).toBe(false); // still typing: not stuck as "reloading"
  fields = [];
  expect(reloadForNewBuild()).toBe(true);
  vi.advanceTimersByTime(10_000);
  expect(reload).toHaveBeenCalledTimes(1);
});
