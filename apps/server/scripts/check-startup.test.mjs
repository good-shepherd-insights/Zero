import { bannedIn, reportedStartupMs } from './check-startup.mjs';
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
