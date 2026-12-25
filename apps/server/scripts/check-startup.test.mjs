import { bannedIn, reportedStartupMs, settledStartupMs } from './check-startup.mjs';
import { expect, it } from 'vitest';

it('finds a banned package by its node_modules path, pnpm layout included', () => {
  const sources = [
    '../../node_modules/.pnpm/prismjs@1.30.0/node_modules/prismjs/prism.js',
    'src/main.ts',
  ];
  expect(bannedIn(sources, ['prismjs', 'tailwindcss'])).toEqual(['prismjs']);
});

it('reads the startup time wrangler reports, and fails loudly when it is missing', () => {
  expect(reportedStartupMs('Total Upload: 10 KiB\nWorker Startup Time: 17.5 ms\n')).toBe(17.5);
  expect(() => reportedStartupMs('Uploaded zero-server-dev')).toThrow(
    /no Worker Startup Time:\nUploaded zero-server-dev/,
  );
});

it('reads twice more when a startup time is over budget, and goes by the middle one', () => {
  const settle = (first, ...more) => [
    settledStartupMs(first, 800, () => more.shift()),
    more.length,
  ];
  expect(settle(794, 0, 0)).toEqual([794, 2]);
  expect(settle(816, 253, 220)).toEqual([253, 0]);
  expect(settle(816, 253, 900)).toEqual([816, 0]);
});
