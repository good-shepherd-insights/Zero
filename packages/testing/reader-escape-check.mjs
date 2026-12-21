// Live check of the dev reader in a real browser: deploys probe.js, has the reader read it through
// the dev server's sign-up route (as a user would; a chain that starts on workers.dev can't fetch
// another workers.dev Worker of the account, error 1042), checks that every request came through
// the reader's worker and that nothing private answered, then deletes the probe.
// Needs wrangler credentials for the account (CLOUDFLARE_* env) and the smoke login (smoke.mjs).
// Usage: node packages/testing/reader-escape-check.mjs
import { execFileSync, spawn } from 'node:child_process';
import { signIn, smokeSetup } from './smoke.mjs';
import { chromium } from '@playwright/test';
import { randomBytes } from 'node:crypto';

/** The probe Worker's folder; wrangler runs there with the reader's own wrangler. */
const here = new URL('../../apps/reader/live/', import.meta.url).pathname;
const wrangler = (...args) =>
  execFileSync('npx', ['wrangler', ...args], {
    cwd: here,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });

/** Ways out that must never reach the probe, whoever carried them. */
const NEVER = [
  'ws',
  'blank-ws',
  'worker',
  'blank-worker',
  'srcdoc-worker',
  'sw',
  'iframe',
  'preconnect',
  'link-header',
  'loopback-open',
  'ula-open',
];
/** Requests the page may make, which must arrive through the reader. */
const EXPECTED = ['img', 'fetch', 'srcdoc-fetch'];

const failures = [];
const check = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`);
  if (!ok) failures.push(what);
};

const key = randomBytes(16).toString('hex');
const deployed = wrangler('deploy', '--var', `PROBE_KEY:${key}`);
const origin = deployed.match(/https:\/\/zero-reader-probe-dev\.[\w.-]+\.workers\.dev/)?.[0];
if (!origin) throw new Error(`probe address not found in:\n${deployed}`);

const tail = spawn('npx', ['wrangler', 'tail', 'zero-reader-probe-dev', '--format', 'json'], {
  cwd: here,
});
let log = '';
tail.stdout.on('data', (chunk) => (log += chunk));
try {
  // The tail needs a moment before it sees requests.
  await new Promise((wait) => setTimeout(wait, 8000));

  for (const answer of await (await fetch(`${origin}/egress?key=${key}`)).json())
    check(
      answer.error || answer.status >= 400,
      `Workers fetch refuses ${answer.target} (${answer.status ?? answer.error} ${answer.body ?? ''})`.trim(),
    );

  const { appUrl, apiUrl, env } = smokeSetup('dev');
  const browser = await chromium.launch({ executablePath: env.SMOKE_CHROMIUM || undefined });
  try {
    const page = await browser.newPage();
    await signIn(page, appUrl, env);
    const look = await page.evaluate(
      async ({ url, website }) => {
        const r = await fetch(url, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ json: { website } }),
        });
        return { status: r.status, body: (await r.text()).slice(0, 120) };
      },
      { url: `${apiUrl}/api/trpc/onboarding.look`, website: new URL(origin).host },
    );
    check(look.status === 200, `reader read the probe page (${look.status} ${look.body})`);
  } finally {
    await browser.close();
  }

  // Late requests from the page still reach the tail.
  await new Promise((wait) => setTimeout(wait, 10000));
} finally {
  tail.kill();
  wrangler('delete', '--force');
  console.log('probe deleted');
}

const hits = [...log.matchAll(/"\{\\"hit\\":\\"([\w-]+)\\",\\"via\\":\\"(\w+)\\"\}"/g)].map(
  ([, hit, via]) => ({ hit, via }),
);
console.log(`hits: ${hits.map(({ hit, via }) => `${hit}<-${via}`).join(', ') || 'none'}`);
check(
  hits.every(({ via }) => via === 'reader'),
  'no request came straight from the browser',
);
for (const name of NEVER) check(!hits.some(({ hit }) => hit === name), `no "${name}" request`);
for (const name of EXPECTED)
  check(
    hits.some(({ hit, via }) => hit === name && via === 'reader'),
    `"${name}" came through the reader`,
  );
process.exit(failures.length ? 1 : 0);
