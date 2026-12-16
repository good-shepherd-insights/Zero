import { bannedIn, busyMs } from './check-startup.mjs';
import { expect, it } from 'vitest';

it('counts only non-idle samples as busy CPU', () => {
  const profile = {
    nodes: [
      { id: 1, callFrame: { functionName: '(idle)' } },
      { id: 2, callFrame: { functionName: 'init' } },
    ],
    samples: [1, 2, 2],
    timeDeltas: [5000, 1000, 2000],
  };
  expect(busyMs(profile)).toBe(3);
});

it('finds a banned package by its node_modules path, pnpm layout included', () => {
  const sources = ['../../node_modules/.pnpm/prismjs@1.30.0/node_modules/prismjs/prism.js', 'src/main.ts'];
  expect(bannedIn(sources, ['prismjs', 'tailwindcss'])).toEqual(['prismjs']);
});
