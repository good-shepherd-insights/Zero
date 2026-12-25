// Startup guard. Cloudflare rejects a worker whose global scope takes over 1 s of CPU (10021).
// Before deploy (offline): fails if a banned package is in the bundle.
// After deploy, `wrangler deploy | node check-startup.mjs --deployed`: echoes the output and
// fails if Cloudflare's reported startup time is over budget, to catch the trend before 1 s.
// The new version is live by then: a failure here is a warning to act on, it holds nothing back.
// Config (env): STARTUP_ENV (wrangler env), STARTUP_BUDGET_MS, STARTUP_BANNED (comma list).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const DEFAULTS = { STARTUP_ENV: 'dev', STARTUP_BUDGET_MS: '800', STARTUP_BANNED: 'prismjs' };
const config = Object.fromEntries(
  Object.entries(DEFAULTS).map(([key, value]) => [key, process.env[key] ?? value]),
);

/** Banned packages found among a source map's sources. */
export const bannedIn = (sources, names) =>
  names.filter((name) => sources.some((source) => source.includes(`node_modules/${name}/`)));

/** The startup time wrangler prints after a deploy; throws with the output if it is missing. */
export const reportedStartupMs = (output) => {
  const match = output.match(/Worker Startup Time: ([\d.]+) ms/);
  if (!match) throw new Error(`wrangler reported no Worker Startup Time:\n${output}`);
  return Number(match[1]);
};

/** The same code reads 253 ms once and 816 ms once, so over budget is judged on the middle of three. */
export const settledStartupMs = (first, budgetMs, readAgain) =>
  first <= budgetMs ? first : [first, readAgain(), readAgain()].sort((a, b) => a - b)[1];

if (process.argv[1] === import.meta.filename) {
  // Printed every run so a loosened guard shows in the logs. STARTUP_ENV differs per deploy script by design.
  console.log(`startup guard: ${JSON.stringify(config)}`);
  for (const key of Object.keys(DEFAULTS))
    if (key !== 'STARTUP_ENV' && config[key] !== DEFAULTS[key])
      console.warn(`warning: ${key}=${config[key]} overrides the default ${DEFAULTS[key]}`);

  if (process.argv.includes('--deployed')) {
    const output = readFileSync(0, 'utf8');
    process.stdout.write(output);
    const budgetMs = Number(config.STARTUP_BUDGET_MS);
    const startupMs = settledStartupMs(reportedStartupMs(output), budgetMs, () => {
      // Uploads the same code as a version that takes no traffic, for one more reading.
      const again = execFileSync(
        'npx',
        ['wrangler', 'versions', 'upload', '--env', config.STARTUP_ENV],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
      );
      process.stdout.write(again);
      return reportedStartupMs(again);
    });
    if (!(startupMs <= budgetMs))
      throw new Error(
        `STARTUP OVER BUDGET: ${startupMs} ms > ${budgetMs} ms (Cloudflare limit 1000)`,
      );
  } else {
    const dir = mkdtempSync(join(tmpdir(), 'startup-'));
    try {
      // The source map lists every bundled file; ask for it explicitly rather than rely on wrangler.jsonc.
      execFileSync(
        'npx',
        [
          'wrangler',
          'deploy',
          '--dry-run',
          '--upload-source-maps',
          '--outdir',
          dir,
          '--env',
          config.STARTUP_ENV,
        ],
        { stdio: ['ignore', 'ignore', 'inherit'] },
      );
      const { sources } = JSON.parse(readFileSync(join(dir, 'main.js.map'), 'utf8'));
      const found = bannedIn(sources, config.STARTUP_BANNED.split(',').filter(Boolean));
      if (found.length) throw new Error(`banned packages in the bundle: ${found.join(', ')}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
