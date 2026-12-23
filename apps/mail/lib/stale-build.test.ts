import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { reloadForNewBuild } from './stale-build';

let fields: object[];
let text: string;
let loaded: () => void;
let bar: ReturnType<typeof newBar>;
const reload = vi.fn();
const newPage = () => {
  vi.stubGlobal('window', { location: { reload } });
  bar = newBar();
};
// root.tsx's bar: one text for a page that shows something, one for a blank page.
const newBar = () => {
  const part = (words: string) => ({
    words,
    hidden: words === 'Still trying.',
    toggleAttribute(_: string, on: boolean) {
      this.hidden = on;
    },
  });
  return {
    hidden: true,
    trying: false,
    children: [part('Needs a reload.'), part('Still trying.')],
    toggleAttribute(_: string, on: boolean) {
      this.trying = on;
    },
    get innerText() {
      return this.hidden ? '' : this.children.find((child) => !child.hidden)!.words;
    },
  };
};
// root.tsx inlines the function's source into the HTML, where no imports or closures exist.
const inlined = new Function(`return (${reloadForNewBuild})()`);

beforeEach(() => {
  vi.useFakeTimers();
  reload.mockClear();
  fields = [];
  text = 'Inbox';
  const store = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  vi.stubGlobal('document', {
    querySelectorAll: () => fields,
    getElementById: () => bar,
    addEventListener: (_: string, listener: () => void) => (loaded = listener),
    body: {
      get innerText() {
        return `${bar.innerText}\n${text}`;
      },
    },
  });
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

test('a blank page tries on every 15s, until it shows something', () => {
  text = ' ';
  for (const wait of [0, 5_000, 10_000, ...Array(20).fill(15_000)]) {
    reload.mockClear();
    expect(inlined()).toBe(true);
    if (wait) {
      vi.advanceTimersByTime(wait - 1);
      expect(reload).not.toHaveBeenCalled();
    }
    vi.advanceTimersByTime(1);
    expect(reload).toHaveBeenCalledTimes(1);
    newPage();
  }
  reload.mockClear();
  expect(inlined()).toBe(true);
  text = 'Sign in'; // rendered while the reload waited
  vi.advanceTimersByTime(60_000);
  expect(reload).not.toHaveBeenCalled();
});

test.each(['getItem', 'setItem'])('storage that throws on %s: every 15s, never at once', (call) => {
  text = '';
  vi.spyOn(sessionStorage, call as 'getItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  expect(inlined()).toBe(true);
  vi.advanceTimersByTime(14_999);
  expect(reload).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(reload).toHaveBeenCalledTimes(1);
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

test('the bar shows when a page with something on it stops reloading', () => {
  sessionStorage.setItem('chunkReloads', JSON.stringify(Array(3).fill(Date.now())));
  expect(inlined()).toBe(false);
  expect(bar).toMatchObject({ hidden: false, trying: false, innerText: 'Needs a reload.' });
});

test('the bar shows when typing stops a reload that waits', () => {
  sessionStorage.setItem('chunkReloads', JSON.stringify([Date.now()]));
  inlined();
  expect(bar.hidden).toBe(true);
  fields = [{ textContent: 'Hi' }];
  vi.advanceTimersByTime(5_000);
  expect(bar).toMatchObject({ hidden: false, innerText: 'Needs a reload.' });
});

test('on a blank page the bar shows from the 4th try, and is not page text', () => {
  text = '';
  for (const wait of [0, 5_000, 10_000]) {
    inlined();
    expect(bar.hidden).toBe(true);
    vi.advanceTimersByTime(wait);
    newPage();
  }
  reload.mockClear();
  expect(inlined()).toBe(true);
  expect(bar).toMatchObject({ hidden: false, trying: true, innerText: 'Still trying.' });
  vi.advanceTimersByTime(15_000);
  expect(reload).toHaveBeenCalledTimes(1);
});

test('a failure that comes before the bar is in the page shows it once it is', () => {
  text = '';
  sessionStorage.setItem('chunkReloads', JSON.stringify(Array(3).fill(Date.now())));
  const later = bar;
  bar = undefined!;
  vi.stubGlobal('document', { ...document, body: null, getElementById: () => bar });
  expect(inlined()).toBe(true);
  bar = later;
  loaded();
  expect(bar).toMatchObject({ hidden: false, trying: true });
});
