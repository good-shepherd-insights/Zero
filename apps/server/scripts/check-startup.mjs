// Fails when the worker bundle contains a banned package, or when Cloudflare measures its
// startup over budget (Cloudflare rejects a global scope over 1 s of CPU, error 10021).
// The time comes from an undeployed `wrangler versions upload`, measured on Cloudflare's
// hardware; the local profile is printed for reference only, since machine load skews it.
// Config (env): STARTUP_ENV (wrangler env), STARTUP_BUDGET_MS, STARTUP_BANNED (comma list).
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const DEFAULTS = { STARTUP_ENV: 'dev', STARTUP_BUDGET_MS: '800', STARTUP_BANNED: 'prismjs' };
const config = Object.fromEntries(
  Object.entries(DEFAULTS).map(([key, value]) => [key, process.env[key] ?? value]),
);
const wranglerEnv = config.STARTUP_ENV;
const budgetMs = Number(config.STARTUP_BUDGET_MS);
const banned = config.STARTUP_BANNED.split(',').filter(Boolean);
if (!(budgetMs > 0)) throw new Error('STARTUP_BUDGET_MS must be positive');

const wrangler = (...args) =>
  execFileSync('npx', ['wrangler', ...args, '--env', wranglerEnv], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  });

/** CPU time (ms) a startup profile spent outside the idle node. */
export const busyMs = (profile) => {
  const idle = new Set(
    profile.nodes.filter((n) => n.callFrame.functionName === '(idle)').map((n) => n.id),
  );
  return profile.samples.reduce(
    (sum, id, i) => (idle.has(id) ? sum : sum + profile.timeDeltas[i] / 1000),
    0,
  );
};

/** Banned packages found among a source map's sources. */
export const bannedIn = (sources, names) =>
  names.filter((name) => sources.some((source) => source.includes(`node_modules/${name}/`)));

/** The startup time wrangler prints after an upload; throws if it stops printing it. */
export const reportedStartupMs = (output) => {
  const match = output.match(/Worker Startup Time: (\d+) ms/);
  if (!match) throw new Error('wrangler did not report a Worker Startup Time');
  return Number(match[1]);
};

if (process.argv[1] === import.meta.filename) {
  // Printed every run so a loosened guard shows in the logs. STARTUP_ENV differs per deploy script by design.
  console.log(
    `startup guard: env ${wranglerEnv}, budget ${budgetMs} ms, banned ${banned.join(', ') || 'none'}`,
  );
  for (const key of Object.keys(DEFAULTS))
    if (key !== 'STARTUP_ENV' && config[key] !== DEFAULTS[key])
      console.warn(`warning: ${key}=${config[key]} overrides the default ${DEFAULTS[key]}`);
  const dir = mkdtempSync(join(tmpdir(), 'startup-'));
  try {
    // The source map lists every bundled file; ask for it explicitly rather than rely on wrangler.jsonc.
    wrangler('deploy', '--dry-run', '--upload-source-maps', '--outdir', dir);
    const found = bannedIn(
      JSON.parse(readFileSync(join(dir, 'main.js.map'), 'utf8')).sources,
      banned,
    );
    if (found.length) throw new Error(`banned packages in the bundle: ${found.join(', ')}`);

    const outfile = join(dir, 'startup.cpuprofile');
    wrangler('check', 'startup', '--outfile', outfile);
    console.log(
      `local startup CPU (reference only): ${Math.round(busyMs(JSON.parse(readFileSync(outfile, 'utf8'))))} ms`,
    );

    const startupMs = reportedStartupMs(
      wrangler('versions', 'upload', '--message', 'startup check (not deployed)'),
    );
    console.log(`Cloudflare startup time: ${startupMs} ms, budget ${budgetMs} ms`);
    if (startupMs > budgetMs) throw new Error('startup time is over budget');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
