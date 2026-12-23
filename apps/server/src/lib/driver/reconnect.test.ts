import { FakeGraph, mail, storageOf } from '../outlook/testing/fake-graph';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { DatabaseSync } from 'node:sqlite';
import * as schema from '../../db/schema';

const pg = new PGlite();
const db = drizzle(pg, { schema });
const profile = vi.fn();
vi.mock('../../env', () => ({
  env: {
    GOOGLE_CLIENT_ID: 'id',
    GOOGLE_CLIENT_SECRET: 'secret',
    MICROSOFT_CLIENT_ID: 'id',
    MICROSOFT_CLIENT_SECRET: 'secret',
    CREDENTIALS_ENCRYPTION_KEYS: `1:${btoa('k'.repeat(32))}`,
  },
}));
vi.mock('../server-utils', () => ({ withDb: (run: (d: unknown) => unknown) => run(db) }));
vi.mock('../gmail-quota-auth', () => ({
  GmailQuotaAuth: class {
    setCredentials() {}
  },
}));
vi.mock('../mail-asset-cache', () => ({ MailAssetCache: class {} }));
vi.mock('@googleapis/gmail', () => ({
  gmail: () => ({ users: { getProfile: profile } }),
}));
vi.mock('@googleapis/people', () => ({
  people: () => ({ people: { get: profile } }),
}));
const { sealToken } = await import('../crypto/stored-tokens');
const { GoogleMailManager } = await import('./google');
const { OutlookMailManager } = await import('./microsoft');

const rows = async () =>
  (
    await pg.query<{ id: string; linked: boolean }>(
      'SELECT id, refresh_token IS NOT NULL AS linked FROM mail0_connection ORDER BY id',
    )
  ).rows;
const refused = (email: string, refreshToken = 'r1') =>
  new GoogleMailManager({
    auth: { userId: 'ann', email, accessToken: 'a', refreshToken },
  })
    .getUserInfo()
    .catch((error: Error) => error.message);

describe('a login Google refuses', () => {
  beforeEach(async () => {
    profile.mockReset().mockRejectedValue(new Error('invalid_grant'));
    const owner = { userId: 'ann', email: 'ann@gmail.test' };
    await pg.exec(`DROP TABLE IF EXISTS mail0_connection;
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text,
        access_token text, refresh_token text, scope text, provider_id text NOT NULL, expires_at timestamp, created_at timestamp, updated_at timestamp, mail_type text);
      INSERT INTO mail0_connection (id, user_id, email, provider_id, access_token, refresh_token) VALUES
        ('gmail', 'ann', 'ann@gmail.test', 'google', 'x', '${await sealToken('r1', owner)}'),
        ('outlook-1', 'ann', 'ann@one.test', 'microsoft', 'x', 'm1'),
        ('outlook-2', 'ann', 'ann@two.test', 'microsoft', 'x', 'm2'),
        ('work', 'ann', 'ann@acme.test', 'cloudflare', 'cloudflare:hosted', 'cloudflare:hosted');`);
  });

  it('marks its own mailbox for reconnect; no mailbox is ever deleted', async () => {
    expect(await refused('ann@gmail.test')).toContain('invalid_grant');
    expect(await rows()).toEqual([
      { id: 'gmail', linked: false },
      { id: 'outlook-1', linked: true },
      { id: 'outlook-2', linked: true },
      { id: 'work', linked: true },
    ]);
  });

  it('touches none while linking a new account, or once the mailbox has a newer login', async () => {
    await refused('');
    await refused('ann@acme.test');
    await refused('ann@gmail.test', 'r0');
    expect((await rows()).every((row) => row.linked)).toBe(true);
    expect(await rows()).toHaveLength(4);
  });

  describe('or Microsoft refuses', () => {
    /** What the token endpoint and Graph answer. */
    let token: () => Response;
    let graph: () => Response;
    const asked: (string | null)[] = [];
    beforeEach(() => {
      asked.length = 0;
      token = () => Response.json({ access_token: 'a', expires_in: 3600 });
      graph = () => Response.json({ mail: 'ann@two.test' });
      vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
        if (!String(url).startsWith('https://login.microsoftonline.com/')) return graph();
        asked.push((init.body as URLSearchParams).get('refresh_token'));
        return token();
      });
    });
    afterEach(() => vi.unstubAllGlobals());
    const second = () =>
      new OutlookMailManager({
        auth: { userId: 'ann', email: 'ann@two.test', accessToken: 'x', refreshToken: 'm2' },
      });
    const unlinked = async () => (await rows()).filter((row) => !row.linked).map((row) => row.id);

    it("signs in with the mailbox's own login, not the person's first Outlook account", async () => {
      expect((await second().getUserInfo()).address).toBe('ann@two.test');
      expect(asked).toEqual(['m2']);
      expect(await unlinked()).toEqual([]);
    });

    it('marks that mailbox when its login expired, and no other', async () => {
      token = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
      await expect(second().getUserInfo()).rejects.toThrow('invalid_grant');
      expect(await unlinked()).toEqual(['outlook-2']);
    });

    it('marks it when Graph refuses the token, not when either is down', async () => {
      token = () => Response.json({ error: 'temporarily_unavailable' }, { status: 503 });
      await expect(second().getUserInfo()).rejects.toThrow();
      expect(await unlinked()).toEqual([]);
      token = () => Response.json({ access_token: 'a' });
      graph = () =>
        Response.json({ error: { code: 'InvalidAuthenticationToken' } }, { status: 401 });
      await expect(second().getUserInfo()).rejects.toThrow();
      expect(await unlinked()).toEqual(['outlook-2']);
    });

    /** A mailbox that is open, as the app keeps it. */
    const open = () =>
      new OutlookMailManager({
        auth: { userId: 'ann', email: 'ann@two.test', accessToken: 'x', refreshToken: 'm2' },
        settings: {
          onReplaced: async (_old, next) => next,
          raws: { get: async () => null, put: async () => {}, drop: async () => {} },
        },
        storage: storageOf(new DatabaseSync(':memory:')),
      });

    it('stops importing into the mailbox once it is marked', async () => {
      token = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
      const mailbox = open();
      expect(await mailbox.syncMailbox()).toEqual({ complete: true, fetched: 0 });
      expect(await unlinked()).toEqual(['outlook-2']);
      asked.length = 0;
      await mailbox.syncMailbox();
      expect(asked).toEqual([]);
    });

    it.each(['signs in again', 'was signed out'])(
      'no longer waits for Microsoft once the person %s',
      async (how) => {
        const mailbox = open();
        token = () => Response.json({ access_token: 'a' });
        const refuse = (status: number, code: string) => () =>
          Response.json({ error: { code } }, { status, headers: { 'Retry-After': '600' } });
        graph = refuse(429, 'TooManyRequests');
        await mailbox.syncMailbox();
        expect(mailbox.syncPauseMs).toBeGreaterThan(500_000);
        // What the app does first when a mailbox is connected again.
        if (how === 'signs in again') await mailbox.dispose();
        else {
          graph = refuse(401, 'InvalidAuthenticationToken');
          await expect(mailbox.getUserInfo()).rejects.toThrow();
        }
        expect(mailbox.syncPauseMs).toBeUndefined();
      },
    );

    it('marks nothing when the mailbox was given a new login meanwhile', async () => {
      const outlook = new FakeGraph();
      outlook.change('IN', mail('a'));
      vi.stubGlobal('fetch', (url: string, init: RequestInit) =>
        String(url).startsWith('https://login.microsoftonline.com/')
          ? Promise.resolve(token())
          : outlook.fetch(url, init),
      );
      token = () => Response.json({ access_token: 'a', expires_in: 1 });
      const mailbox = open();
      while (!(await mailbox.syncMailbox()).complete);
      expect(mailbox.pendingThreadChanges(5)).toHaveLength(1);

      token = () => Response.json({ error: 'invalid_grant' }, { status: 400 });
      await pg.exec(`UPDATE mail0_connection SET refresh_token = 'm3' WHERE id = 'outlook-2'`);
      const error = await mailbox.syncMailbox().catch((thrown: Error) => thrown);
      // On Microsoft's own words the caller would mark the mailbox, whatever its login is now.
      expect(String((error as Error).message)).not.toContain('invalid_grant');
      expect(error).toBeInstanceOf(Error);
      expect(await unlinked()).toEqual([]);
      expect(mailbox.pendingThreadChanges(5)).toEqual([]);
    });
  });
});

describe('a login an IMAP server refuses', () => {
  it('marks its mailbox, unless it was given another password since', async () => {
    const { markImapRefused } = await import('../mail-providers/imap');
    await pg.exec(`DROP TABLE IF EXISTS mail0_connection_imap;
      CREATE TABLE mail0_connection_imap (connection_id text PRIMARY KEY, encrypted_secret text);
      INSERT INTO mail0_connection_imap VALUES ('imap', 'new');
      INSERT INTO mail0_connection (id, user_id, email, provider_id, access_token, refresh_token)
        VALUES ('imap', 'ann', 'ann@imap.test', 'imap', 'imap:managed', 'imap:managed');`);
    const refusedWith = (ciphertext: string) =>
      markImapRefused({ connectionId: 'imap', secret: { ciphertext } } as never);
    const linked = async () => (await rows()).find((row) => row.id === 'imap')?.linked;
    await refusedWith('old');
    expect(await linked()).toBe(true);
    await refusedWith('new');
    expect(await linked()).toBe(false);
  });
});
