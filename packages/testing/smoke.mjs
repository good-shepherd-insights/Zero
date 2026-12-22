// Smoke check after a deploy: a real Zitadel sign-in of an existing user, then the calls every page
// needs. Fails (exit 1) on the first one that isn't 200. Run by each app's deploy:<env>.
// Usage: node smoke.mjs <env>; the addresses come from apps/mail/.env.<env>.
// Login from SMOKE_ENV_FILE (default ~/.config/0mail-<env>/smoke.env, never committed):
// SMOKE_EMAIL, SMOKE_PASSWORD, optional SMOKE_TOTP_SECRET (base32) and SMOKE_CHROMIUM (browser path).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { chromium } from '@playwright/test';
import { createHmac } from 'node:crypto';
import { parseEnv } from 'node:util';
import { homedir } from 'node:os';

/** RFC 6238 code for a base32 secret at a time in ms. */
export function totp(secret, now = Date.now()) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const bits = [...secret.replace(/=+$/, '').toUpperCase()]
    .map((ch) => alphabet.indexOf(ch).toString(2).padStart(5, '0'))
    .join('');
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30000)));
  const h = createHmac('sha1', key).update(counter).digest();
  return String((h.readUInt32BE(h[19] & 15) & 0x7fffffff) % 1e6).padStart(6, '0');
}

/** Sends one message in the app's AI chat and reads the streamed reply off its WebSocket. */
async function chatReply(page, appUrl) {
  let text = '';
  let source;
  const done = new Promise((resolve) =>
    page.on('websocket', (ws) =>
      ws.on('framereceived', ({ payload }) => {
        const frame = JSON.parse(String(payload));
        if (frame.type !== 'cf_agent_use_chat_response') return;
        // The app holds two sockets to the same chat, and each gets the reply: read one.
        source ??= ws;
        if (ws !== source) return;
        for (const chunk of String(frame.body ?? '')
          .split('\n')
          .filter(Boolean)) {
          const part = JSON.parse(chunk.replace(/^data: /, ''));
          if (part?.type === 'text-delta') text += part.delta;
          if (part?.type === 'error') text += `[error ${part.errorText}]`;
        }
        if (frame.done) resolve();
      }),
    ),
  );
  await page.goto(`${appUrl}/mail/inbox?aiSidebar=true`);
  const input = page.locator('[contenteditable=true]').last();
  await input.click();
  await input.pressSequentially('Smoke check: reply with the single word OK.');
  await page.keyboard.press('Enter');
  const finished = await Promise.race([
    done.then(() => true),
    page.waitForTimeout(90000).then(() => false),
  ]);
  const ok = finished && text.trim() && !text.includes('[error');
  return [ok ? 200 : 500, JSON.stringify(text.trim().slice(0, 120) || 'no reply')];
}

const envFile = (path) => parseEnv(readFileSync(path, 'utf8'));

/** Signs the smoke user in through Zitadel (login from smoke.env), ending on the app's mail page. */
export async function signIn(page, appUrl, env) {
  await page.goto(`${appUrl}/login`);
  // The app sends the browser on to the sign-in form (Zitadel, on its own or the app's domain).
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
  await page.waitForLoadState('networkidle');
  await page.locator('input').first().fill(env.SMOKE_EMAIL);
  await page.getByRole('button', { name: 'Continue', exact: true }).click();
  await page.locator('input[type=password]').fill(env.SMOKE_PASSWORD);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.waitForURL((u) => u.href.startsWith(`${appUrl}/mail`) || /\/mfa/.test(u.pathname));
  if (/\/mfa/.test(new URL(page.url()).pathname) && env.SMOKE_TOTP_SECRET) {
    await page.getByText('Authenticator App', { exact: true }).click();
    await page.locator('input').first().fill(totp(env.SMOKE_TOTP_SECRET));
    await page
      .getByRole('button', { name: /Continue|Verify|Submit/ })
      .first()
      .click();
  }
  await page.waitForURL((u) => u.href.startsWith(`${appUrl}/mail`), { timeout: 60000 });
}

/** The app and API addresses and the smoke login for `mode` (dev, staging, production). */
export const smokeSetup = (mode) => {
  const app = envFile(new URL(`../../apps/mail/.env.${mode}`, import.meta.url));
  return {
    appUrl: app.VITE_PUBLIC_APP_URL,
    apiUrl: app.VITE_PUBLIC_BACKEND_URL,
    env: envFile(process.env.SMOKE_ENV_FILE ?? `${homedir()}/.config/0mail-${mode}/smoke.env`),
  };
};

async function main([mode]) {
  if (!mode) throw new Error('usage: node smoke.mjs <env>');
  const { appUrl, apiUrl, env } = smokeSetup(mode);
  const started = Date.now();
  const browser = await chromium.launch({ executablePath: env.SMOKE_CHROMIUM || undefined });
  const page = await browser.newPage();
  // Kept for the failure report: what the page said, since nothing server-side records it.
  const consoleLog = [];
  const note = (s) => consoleLog.push(`${new Date().toISOString()} ${s}`);
  page.on('console', (m) => note(`${m.type()} ${m.text()}`));
  page.on('pageerror', (e) => note(`pageerror ${e.message}`));
  page.on('requestfailed', (r) => note(`requestfailed ${r.url()} ${r.failure()?.errorText}`));
  // A script or stylesheet answered with HTML or an error status: the blank-page case.
  page.on('response', (r) => {
    const type = r.request().resourceType();
    if (
      (type === 'script' || type === 'stylesheet') &&
      ((!r.ok() && r.status() !== 304) || r.headers()['content-type']?.includes('text/html'))
    )
      note(`bad ${type} ${r.status()} ${r.url()} ${JSON.stringify(r.headers())}`);
  });
  const check = (name, status, detail = '') => {
    console.log(`smoke ${name}: ${status}${detail && ` ${detail}`}`);
    if (status !== 200) throw new Error(`smoke ${name} returned ${status}`);
  };
  try {
    await signIn(page, appUrl, env);

    // A page loaded while a deploy spreads reloads itself once its code files come back as HTML
    // (lib/stale-build.ts, React Router). Wait for that reload and ask again; a page that is still
    // reloading after 60s, or has reloaded more than 3 times, fails the check as before. Reloads are
    // counted as page loads: one reload can fail several attempts before the new page is ready.
    let reloads = 0;
    page.on('load', () => reloads++);
    const settleBy = Date.now() + 60_000;
    const get = async (url) => {
      for (;;) {
        try {
          return await page.evaluate(async (u) => {
            const r = await fetch(u, { credentials: 'include' });
            return { status: r.status, body: await r.text() };
          }, url);
        } catch (error) {
          if (
            !/Execution context was destroyed/.test(error.message) ||
            reloads > 3 ||
            Date.now() > settleBy
          )
            throw error;
          note(`page reloaded (${reloads}), waiting for it to load again`);
          // Right after the error the old page can still count as loaded, so give the new one a moment.
          await page.waitForTimeout(250);
          await page.waitForLoadState('load', { timeout: Math.max(1, settleBy - Date.now()) });
        }
      }
    };
    const trpc = async (path, input = null) => {
      const r = await get(
        `${apiUrl}/api/trpc/${path}?input=${encodeURIComponent(JSON.stringify({ json: input }))}`,
      );
      return {
        status: r.status,
        data: r.status === 200 ? JSON.parse(r.body).result.data.json : r.body.slice(0, 200),
      };
    };

    const session = JSON.parse((await get(`${apiUrl}/api/auth/get-session`)).body);
    const existing = session?.user && Date.parse(session.user.createdAt) < started;
    check(
      'sign-in',
      existing ? 200 : 401,
      existing ? session.user.email : 'no session or a new user',
    );

    const connections = await trpc('connections.list');
    const mailbox = connections.data?.connections?.[0]?.id;
    check(
      'mailboxes',
      mailbox ? connections.status : 404,
      `${connections.data?.connections?.length ?? 0}`,
    );
    const threads = await trpc('mail.listThreads', { folder: 'inbox', maxResults: 5 });
    check('inbox', threads.status, `${threads.data?.threads?.length ?? threads.data} threads`);
    const labels = await trpc('labels.list');
    check(
      'labels',
      labels.status,
      `${Array.isArray(labels.data) ? labels.data.length : labels.data} labels`,
    );
    const chat = await get(`${apiUrl}/agents/zero-agent/${mailbox}/conversations`);
    check('chat history', chat.status);
    check('chat reply', ...(await chatReply(page, appUrl)));
    const billing = await trpc('billing.account');
    check('billing', billing.status);
  } catch (error) {
    const dir = new URL(
      `./smoke-failures/${mode}-${new Date().toISOString().replace(/[:.]/g, '-')}/`,
      import.meta.url,
    );
    mkdirSync(dir, { recursive: true });
    writeFileSync(new URL('console.log', dir), `${page.url()}\n${consoleLog.join('\n')}\n`);
    await page
      .screenshot({ path: new URL('page.png', dir).pathname, fullPage: true })
      .catch(() => {});
    console.error(`smoke failure saved to ${dir.pathname}`);
    throw error;
  } finally {
    await browser.close();
  }
}

if (import.meta.url === `file://${process.argv[1]}`)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
