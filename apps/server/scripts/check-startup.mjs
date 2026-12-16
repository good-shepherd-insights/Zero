// Fails when the worker bundle contains a banned package or its startup CPU is over budget.
// Cloudflare rejects a worker whose global scope takes over 1 s of CPU (error 10021).
// Config (env): STARTUP_ENV (wrangler env, default dev), STARTUP_BUDGET_MS (default 1000),
// STARTUP_RUNS (median of, default 3), STARTUP_BANNED (comma list, default prismjs).
// Local CPU is slower than Cloudflare's, so the budget is conservative.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DEFAULTS = { STARTUP_ENV: 'dev', STARTUP_BUDGET_MS: '1000', STARTUP_RUNS: '3', STARTUP_BANNED: 'prismjs' };
const config = Object.fromEntries(Object.entries(DEFAULTS).map(([key, value]) => [key, process.env[key] ?? value]));
const wranglerEnv = config.STARTUP_ENV;
const budgetMs = Number(config.STARTUP_BUDGET_MS);
const runs = Number(config.STARTUP_RUNS);
const banned = config.STARTUP_BANNED.split(',').filter(Boolean);
if (!(budgetMs > 0) || !(runs > 0)) throw new Error('STARTUP_BUDGET_MS and STARTUP_RUNS must be positive');

const wrangler = (...args) =>
  execFileSync('npx', ['wrangler', ...args, '--env', wranglerEnv], { stdio: ['ignore', 'ignore', 'inherit'] });

/** CPU time (ms) a startup profile spent outside the idle node. */
export const busyMs = (profile) => {
  const idle = new Set(profile.nodes.filter((n) => n.callFrame.functionName === '(idle)').map((n) => n.id));
  return profile.samples.reduce((sum, id, i) => (idle.has(id) ? sum : sum + profile.timeDeltas[i] / 1000), 0);
};

/** Banned packages found among a source map's sources. */
export const bannedIn = (sources, names) =>
  names.filter((name) => sources.some((source) => source.includes(`node_modules/${name}/`)));

if (process.argv[1] === import.meta.filename) {
  // Printed every run so a loosened guard shows in the logs. STARTUP_ENV differs per deploy script by design.
  console.log(`startup guard: env ${wranglerEnv}, budget ${budgetMs} ms, runs ${runs}, banned ${banned.join(', ') || 'none'}`);
  for (const key of ['STARTUP_BUDGET_MS', 'STARTUP_RUNS', 'STARTUP_BANNED'])
    if (config[key] !== DEFAULTS[key]) console.warn(`warning: ${key}=${config[key]} overrides the default ${DEFAULTS[key]}`);
  const dir = mkdtempSync(join(tmpdir(), 'startup-'));
  try {
    // The source map lists every bundled file; ask for it explicitly rather than rely on wrangler.jsonc.
    wrangler('deploy', '--dry-run', '--upload-source-maps', '--outdir', dir);
    const found = bannedIn(JSON.parse(readFileSync(join(dir, 'main.js.map'), 'utf8')).sources, banned);

    const times = [];
    for (let run = 0; run < runs; run++) {
      const outfile = join(dir, `startup-${run}.cpuprofile`);
      wrangler('check', 'startup', '--outfile', outfile);
      times.push(busyMs(JSON.parse(readFileSync(outfile, 'utf8'))));
    }
    const median = times.sort((a, b) => a - b)[Math.floor(times.length / 2)];

    console.log(`startup CPU (median of ${runs}): ${Math.round(median)} ms, budget ${budgetMs} ms`);
    if (found.length) console.error(`banned packages in the bundle: ${found.join(', ')}`);
    if (median > budgetMs) console.error('startup CPU is over budget');
    process.exitCode = found.length || median > budgetMs ? 1 : 0;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
