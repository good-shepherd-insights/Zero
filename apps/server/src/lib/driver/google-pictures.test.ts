import {
  GmailQuotaStore,
  gmailLimits,
  mostGmailPictures,
  type GmailPriority,
} from '../gmail-quota-store';
import { GMAIL_PICTURE_COST as PICTURE, GMAIL_TEXT_COST as TEXT } from '../gmail-quota-cost';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { OAuth2Client } from 'google-auth-library';
import { withGmailPriority } from '../gmail-priority';
import { GoogleMailManager } from './google';
import { DatabaseSync } from 'node:sqlite';

const governor = vi.hoisted(() => ({ reserve: vi.fn(), release: vi.fn(), cooldown: vi.fn() }));
vi.mock('../../env', () => ({
  env: {
    GOOGLE_CLIENT_ID: '123-test',
    GOOGLE_CLIENT_SECRET: 'secret',
    GMAIL_QUOTA: { idFromName: (name: string) => name, get: () => governor },
  },
}));
// Its hashing runs outside the test's clock.
vi.mock('../mail-asset-cache', () => ({
  MailAssetCache: class {
    read(_key: unknown, load: () => unknown) {
      return load();
    }
  },
}));
vi.mock('../server-utils', () => ({ getActiveConnection: vi.fn(), getZeroDB: vi.fn() }));

const { mailbox } = gmailLimits({});
const FULL = mailbox * 0.7;
let store: GmailQuotaStore;
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(600_000);
  const db = new DatabaseSync(':memory:');
  store = new GmailQuotaStore({
    exec: (sql, ...args) =>
      /^SELECT/i.test(sql)
        ? (db.prepare(sql).all(...args) as Record<string, string | number | null>[])
        : (db.prepare(sql).run(...args), []),
    transaction: (run) => run(),
  });
  store.initialize();
  governor.reserve.mockImplementation(async (mailbox, units, priority) =>
    store.reserve(mailbox, units, priority, Date.now(), true),
  );
  governor.release.mockImplementation(async (lease) => store.release(lease));
});
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

/** A thread at Google: so many messages, with so many pictures in each. */
const thread = (messages: number, each: number) => {
  const calls = { text: 0, pictures: 0, open: 0, mostOpen: 0 };
  const gmail = new GoogleMailManager({
    auth: { userId: 'u', email: 'box', accessToken: '', refreshToken: '' },
  });
  const { auth } = gmail as unknown as { auth: OAuth2Client };
  auth.setCredentials({ access_token: 'test', expiry_date: Date.now() + 3_600_000 });
  const answer = (url: string) => {
    const picture = url.match(/attachments\/(.+)$/)?.[1];
    if (picture) return { data: btoa(picture) };
    // Google gives a picture another id each time the text is read.
    const read = ++calls.text;
    const ids = Array.from({ length: each }, (_, p) => p);
    return {
      messages: Array.from({ length: messages }, (_, m) => ({
        id: `m${m}`,
        payload: {
          headers: [{ name: 'Date', value: 'Thu, 24 Dec 2026 12:00:00 +0000' }],
          parts: [
            {
              mimeType: 'text/html',
              body: { data: btoa(ids.map((p) => `<img src="cid:p${p}">`).join('')) },
            },
            ...ids.map((p) => ({
              mimeType: 'image/png',
              headers: [
                { name: 'Content-Disposition', value: 'inline' },
                { name: 'Content-ID', value: `<p${p}>` },
              ],
              body: { attachmentId: `r${read}m${m}p${p}` },
            })),
          ],
        },
      })),
    };
  };
  vi.spyOn(auth.transporter, 'request').mockImplementation(async (options) => {
    const url = String(options.url).split('?')[0]!;
    if (url.includes('/attachments/')) calls.pictures++;
    calls.mostOpen = Math.max(calls.mostOpen, ++calls.open);
    await new Promise((resolve) => setTimeout(resolve, 100));
    calls.open--;
    return { data: answer(url), status: 200, statusText: 'OK', headers: {}, config: {} } as never;
  });
  /** Reads it, and gives what came of it and how long that took. */
  const read = async (priority: GmailPriority) => {
    const from = Date.now();
    let result: { shown: number } | { refused: unknown } | undefined;
    withGmailPriority(priority, () => gmail.get('t')).then(
      (got) => {
        const html = got.messages.map((message) => message.decodedBody).join('');
        // Each in its own place, though `p1` starts `p10`.
        const own = [...html.matchAll(/src="data:image\/png;base64,([^"]*)"/g)].filter(
          ([, data], i) => data === btoa(`r${calls.text}m${Math.floor(i / each)}p${i % each}`),
        );
        result = { shown: own.length };
      },
      (refused: unknown) => (result = { refused }),
    );
    for (let i = 0; !result && i < 2000; i++) await vi.advanceTimersByTimeAsync(50);
    return { result, ms: Date.now() - from };
  };
  return { calls, read };
};
/** Units used `ago` ms before now. */
const used = (units: number, ago: number) => {
  for (let left = units; left > 0; left -= 1000)
    store.reserve('box', Math.min(left, 1000), 'foreground', Date.now() - ago);
};
const charged = () => governor.reserve.mock.calls.map(([, units]) => units);

it('an email with far more pictures than open slots comes in on the first try, one picture at a time', async () => {
  const { calls, read } = thread(6, 5);
  expect((await read('backfill')).result).toEqual({ shown: 30 });
  expect(calls).toMatchObject({ text: 1, pictures: 30, mostOpen: 1 });
  // All pictures were charged once.
  expect(charged()).toEqual([TEXT, 30 * PICTURE]);
  expect(store.status('box', Date.now()).mailboxUsed).toBe(TEXT + 30 * PICTURE);
});

it('an email read right after a pause waits for the room its pictures need', async () => {
  // Room for the text only; two seconds later there is more.
  used(200, 59_000);
  used(FULL - 200 - TEXT, 20_000);
  const { calls, read } = thread(1, 3);
  const { result, ms } = await read('backfill');
  expect(result).toEqual({ shown: 3 });
  expect(calls).toMatchObject({ text: 1, pictures: 3 });
  expect(ms).toBeLessThan(3000);
  // Asked again when the limiter said so, not in between.
  expect(charged()).toEqual([TEXT, 3 * PICTURE, 3 * PICTURE]);
});

it('pictures that get no room are not asked for, and hold the mailbox no longer than the limit', async () => {
  used(FULL - TEXT, 20_000);
  const { calls, read } = thread(1, 1);
  const late = await read('backfill');
  // There is room in 40 seconds only, so it does not wait at all.
  expect(late.result).toMatchObject({ refused: { quotaDeferred: true, partway: true } });
  expect(late.ms).toBeLessThan(1000);

  // Always room soon, and then taken by somebody else.
  governor.reserve.mockImplementation(async (_mailbox, units) =>
    units === TEXT
      ? { allowed: true }
      : { allowed: false, retryAt: Date.now() + 3000, scope: 'mailbox' },
  );
  const taken = await read('backfill');
  expect(taken.result).toMatchObject({ refused: { quotaDeferred: true, partway: true } });
  expect(taken.ms).toBeGreaterThan(8000);
  expect(taken.ms).toBeLessThan(11_000);
  expect(calls.pictures).toBe(0);
});

it.each([1, 10, 20, 30, 40, 50, 60])(
  'an email with the most pictures comes in after a few tries, last used %i s ago',
  async (ago) => {
    const most = mostGmailPictures(mailbox);
    used(FULL - TEXT, ago * 1000);
    // One picture more than the most, which is left out.
    const { calls, read } = thread(1, most + 1);
    let { result } = await read('backfill');
    for (let tries = 1; 'refused' in result! && tries < 10; tries++) {
      const { retryAt } = result.refused as { retryAt: number };
      await vi.advanceTimersByTimeAsync(Math.max(1000, retryAt - Date.now()));
      ({ result } = await read('backfill'));
    }
    expect(result).toEqual({ shown: most });
    expect(calls.pictures).toBe(most);
  },
);

it('the most pictures follow the allowance', () => {
  expect(mostGmailPictures(mailbox)).toBeGreaterThan(mostGmailPictures(mailbox / 2));
  expect(mostGmailPictures(100)).toBe(0);
});

it('without a free slot, background reads ask once a second and an opened email ten times', async () => {
  for (let i = 0; i < 8; i++) store.reserve('box', 1, 'foreground', Date.now(), true);
  const { read } = thread(1, 1);
  const asks = async (priority: GmailPriority) => {
    governor.reserve.mockClear();
    const { result } = await read(priority);
    expect(result).toMatchObject({ refused: { quotaDeferred: true } });
    return governor.reserve.mock.calls.length;
  };
  // The text of an old email: once, and the queue comes back a second later at the soonest.
  expect(await asks('backfill')).toBe(1);
  expect(await asks('foreground')).toBe(21);
  // Its pictures, when the slots fill up after the text.
  const { reserve } = store;
  governor.reserve.mockImplementation(async (name, units, priority) =>
    units === TEXT
      ? { allowed: true }
      : reserve.call(store, name, units, priority, Date.now(), true),
  );
  expect(await asks('backfill')).toBe(12);
});

it('an email somebody opens still loads its pictures side by side', async () => {
  const { calls, read } = thread(6, 1);
  expect((await read('foreground')).result).toEqual({ shown: 6 });
  expect(calls.mostOpen).toBe(6);
});
