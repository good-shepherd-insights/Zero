import { afterEach, expect, test, vi } from 'vitest';
import { reloadForNewBuild } from './stale-build';

afterEach(() => vi.unstubAllGlobals());

// root.tsx inlines the function's source into the HTML, where no imports or closures exist.
test('reloadForNewBuild runs from its source text alone, once per 10s', () => {
  const store = new Map<string, string>();
  const reload = vi.fn();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => store.set(k, v),
  });
  vi.stubGlobal('window', { location: { reload } });
  const inlined = new Function(`return (${reloadForNewBuild})()`);

  expect(inlined()).toBe(true);
  expect(inlined()).toBe(false);
  expect(reload).toHaveBeenCalledTimes(1);
});
