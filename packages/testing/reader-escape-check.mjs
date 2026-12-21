// Live check of the dev reader in a real browser: deploys probe.js, has the reader read it through
// the dev server's sign-up route (as a user would; a chain that starts on workers.dev can't fetch
// another workers.dev Worker of the account, error 1042), checks that every request came through
// the reader's worker and that nothing private answered, then deletes the probe.
// Needs wrangler credentials for the dev account (CLOUDFLARE_* env), READER_CHECK_DEV_ACCOUNT_ID
// set to that account's id, and the smoke login (smoke.mjs).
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

// The probe goes only to the dev account named in the env; wrangler deploys to CLOUDFLARE_ACCOUNT_ID.
const devAccount = process.env.READER_CHECK_DEV_ACCOUNT_ID;
if (!devAccount || process.env.CLOUDFLARE_ACCOUNT_ID !== devAccount)
  throw new Error('CLOUDFLARE_ACCOUNT_ID must equal READER_CHECK_DEV_ACCOUNT_ID (the dev account)');

const key = randomBytes(16).toString('hex');
let tail;
let deployed = false;
let log = '';
try {
  // Set first: a deploy that fails late may still have uploaded the probe.
  deployed = true;
  const out = wrangler('deploy', '--var', `PROBE_KEY:${key}`);
  const origin = out.match(/https:\/\/zero-reader-probe-dev\.[\w.-]+\.workers\.dev/)?.[0];
  if (!origin) throw new Error(`probe address not found in:\n${out}`);

  tail = spawn('npx', ['wrangler', 'tail', 'zero-reader-probe-dev', '--format', 'json'], {
    cwd: here,
  });
  tail.stdout.on('data', (chunk) => (log += chunk));
  // The tail needs a moment before it sees requests.
  await new Promise((wait) => setTimeout(wait, 8000));

  const egress = await fetch(`${origin}/egress?key=${key}`);
  if (!egress.ok) throw new Error(`probe /egress returned ${egress.status}`);
  // Cloudflare's own refusal: 1003 for an IP literal, 1016 for a host that resolves privately.
  for (const answer of await egress.json())
    check(
      /error code: 10(03|16)\b/.test(answer.body ?? ''),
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
  tail?.kill();
  if (deployed)
    try {
      wrangler('delete', '--force');
      console.log('probe deleted');
    } catch (error) {
      const said = `${error.message}\n${error.stdout ?? ''}${error.stderr ?? ''}`;
      // Nothing to delete: the deploy never uploaded it.
      if (/not found|does not exist|\[code: 100(07|90)\]/i.test(said))
        console.log('probe was never deployed');
      else {
        console.log(
          `FAIL probe not deleted, delete zero-reader-probe-dev by hand: ${error.message}`,
        );
        failures.push('probe deleted');
      }
    }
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
