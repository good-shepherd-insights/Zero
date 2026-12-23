import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeGraph, mail, storageOf } from './testing/fake-graph';
import { Client } from '@microsoft/microsoft-graph-client';
import { ImapIndexStore } from '../imap/imap-store';
import { messageTags } from '../imap/message-tags';
import { DatabaseSync } from 'node:sqlite';
import { OutlookSync } from './sync';
import config from './sync.json';

let graph: FakeGraph;
let db: DatabaseSync;
let store: ImapIndexStore;
const open = (login = async () => 'token', onForgotten?: (uids: number[]) => Promise<void>) => {
  const storage = storageOf(db);
  store = new ImapIndexStore(storage);
  store.initialize();
  const client = Client.initWithMiddleware({ authProvider: { getAccessToken: login } });
  return new OutlookSync(client, store, storage, onForgotten);
};
/** Each message in the index as `subject: labels`. */
const index = () =>
  store
    .threadsByDate(100_000, 0)
    .flatMap((id) => store.threadMessages(id))
    .map((m) => {
      const labels = messageTags(store, m).tags.map(({ id, name }) => {
        const path = store.folderByLabel(id)?.path;
        return id.startsWith('F_') ? path : name;
      });
      return `${m.subject.replace('Subject ', '')}: ${labels.sort().join(' ')}`;
    })
    .sort();
const settle = async (sync: OutlookSync) => {
  for (let i = 0; i < 50; i++) if ((await sync.run()).complete) return;
  throw new Error('never settled');
};

beforeEach(() => {
  graph = new FakeGraph();
  db = new DatabaseSync(':memory:');
  vi.stubGlobal('fetch', graph.fetch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('an Outlook mailbox', () => {
  it('imports every folder but the outbox, as labels, and starts no AI work on old mail', async () => {
    graph.change('IN', mail('a'), mail('b', 2, { isRead: true }), mail('c', 3));
    graph.change('SENT', mail('s', 1, { conversationId: 'c-a', isRead: true }));
    graph.change('OUT', mail('leaving'));
    graph.change('KENT', mail('k', 1, { flag: { flagStatus: 'flagged' } }));
    const sync = open();
    await settle(sync);
    expect(index()).toEqual([
      'a: INBOX UNREAD',
      'b: INBOX',
      'c: INBOX UNREAD',
      'k: KENT STARRED UNREAD',
      's: SENT',
    ]);
    // The reply is in its conversation, though nothing in its headers says so.
    const [a] = store.threadsInFolder('SENT', 1);
    expect(store.threadMessages(a!.threadId).map((m) => m.subject)).toEqual([
      'Subject a',
      'Subject s',
    ]);
    expect(db.prepare("SELECT name FROM outlook_folders WHERE path = 'KENT'").get()).toEqual({
      name: 'Jobs/Kent',
    });
    expect(store.takeNewMail()).toEqual([]);
    const first = graph.asked.find(({ path }) => path.startsWith('/IN/messages'))!;
    expect(first.prefer).toBe(`IdType="ImmutableId", odata.maxpagesize=${config.pageSize}`);
    expect(first.path).toMatch(
      /\$filter=receivedDateTime ge \d{4}-.*&\$orderby=receivedDateTime desc$/,
    );
  });

  it('files new mail once, and follows reads, moves and deletes', async () => {
    graph.change('IN', mail('a'), mail('b'));
    const sync = open();
    await settle(sync);
    const threads = store.threadsByDate(9, 0);
    graph.change('IN', mail('new'), mail('draft', 0, { isDraft: true }));
    // Graph may send only what changed.
    graph.change('IN', { id: 'a', isRead: true });
    graph.move('b', 'IN', 'KENT');
    await settle(sync);
    expect(index()).toEqual([
      'a: INBOX',
      'b: KENT UNREAD',
      'draft: DRAFT INBOX',
      'new: INBOX UNREAD',
    ]);
    expect(store.threadsByDate(9, 0)).toEqual(expect.arrayContaining(threads));
    // The moved message is not new, and nor is a draft.
    expect(store.takeNewMail()).toEqual([
      store
        .threadsInFolder('IN', 9)
        .map((t) => t.threadId)
        .find((id) => store.threadMessages(id)[0]!.subject === 'Subject new'),
    ]);
    graph.change('KENT', { id: 'b', '@removed': { reason: 'deleted' } });
    await settle(sync);
    expect(index()).toEqual(['a: INBOX', 'draft: DRAFT INBOX', 'new: INBOX UNREAD']);
  });

  it('goes on where an import stopped, without repeats or gaps', async () => {
    graph.pageSize = 1;
    const ids = Array.from({ length: config.pagesPerPass * 2 + 3 }, (_, i) => `m${i}`);
    graph.change('IN', ...ids.map((id) => mail(id)));
    // Each pass is a new worker, and one is refused in the middle.
    graph.fail.push({ match: /skiptoken=list:13/, status: 503 });
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    for (let i = 0; i < 9; i++) {
      await open().run();
      vi.setSystemTime(Date.now() + config.pauseSeconds * 1000);
    }
    expect(index()).toEqual(ids.map((id) => `${id}: INBOX UNREAD`).sort());
    const pages = graph.asked.filter(({ path }) => /\/IN\/messages.*(filter|skiptoken)/.test(path));
    // Every page once, and the refused one again.
    expect(pages).toHaveLength(ids.length + 1);
  });

  it.each([
    [410, undefined],
    [400, 'SyncStateNotFound'],
  ])('lists a folder again when its link expired (%s %s)', async (status, code) => {
    graph.change('IN', mail('kept'), mail('deleted'), mail('moved'), mail('read'));
    const sync = open();
    await settle(sync);
    store.clearDirty(store.dirtyThreads(99));
    // What changed while the link was no use is in no feed.
    graph.mail.IN = [mail('kept'), mail('read', 1, { isRead: true }), mail('new', 0)];
    graph.change('KENT', mail('moved'));
    graph.pageSize = 1;
    graph.fail.push({ match: /IN\/messages.*deltatoken/, status, code });
    // The new listing stops too: nothing is dropped until it is whole.
    graph.fail.push({ match: /IN\/messages.*skiptoken=list:1/, status: 500 });
    await expect(sync.run()).rejects.toMatchObject({ statusCode: 500 });
    expect(index()).toEqual([
      'deleted: INBOX UNREAD',
      'kept: INBOX UNREAD',
      'moved: INBOX KENT UNREAD',
      'read: INBOX UNREAD',
    ]);
    await settle(sync);
    expect(index()).toEqual([
      'kept: INBOX UNREAD',
      'moved: KENT UNREAD',
      'new: INBOX UNREAD',
      'read: INBOX',
    ]);
    expect(store.takeNewMail()).toHaveLength(1);
  });

  it('keeps mail older than what Graph lists again', async () => {
    vi.spyOn(config, 'listedMax', 'get').mockReturnValue(2);
    graph.change('IN', mail('a'), mail('b'));
    const sync = open();
    await settle(sync);
    graph.change('IN', mail('old', 30));
    await settle(sync);
    graph.mail.IN = graph.mail.IN!.filter(({ id }) => id !== 'old');
    graph.fail.push({ match: /IN\/messages.*deltatoken/, status: 410 });
    await settle(sync);
    expect(index()).toContain('old: INBOX UNREAD');
  });

  it('waits as long as Graph asks, and stops at a refused login', async () => {
    graph.change('IN', mail('a'));
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    graph.fail.push({ match: /IN\/messages/, status: 429, retryAfter: '120' });
    const sync = open();
    expect(await sync.run()).toEqual({ complete: false, fetched: 0 });
    const asked = graph.asked.length;
    vi.setSystemTime(Date.now() + 119_000);
    await sync.run();
    expect(graph.asked).toHaveLength(asked);
    vi.setSystemTime(Date.now() + 2_000);
    await settle(sync);
    expect(index()).toEqual(['a: INBOX UNREAD']);
    graph.fail.push({ match: /IN\/messages/, status: 401 });
    await expect(sync.run()).rejects.toMatchObject({ statusCode: 401 });
    const refused = open(async () => {
      throw new Error('invalid_grant');
    });
    await expect(refused.run()).rejects.toThrow('invalid_grant');
  });

  it('keeps the wait Graph asked for when it is unloaded, and forgets it once it is over', async () => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    const saved = () => db.prepare('SELECT until FROM outlook_pause').all();
    graph.fail.push({ match: /IN\/messages/, status: 429, retryAfter: '120' });
    await open().run();
    const asked = graph.asked.length;
    const sync = open();
    expect(await sync.run()).toEqual({ complete: false, fetched: 0 });
    expect(graph.asked).toHaveLength(asked);
    expect(sync.pauseMs).toBe(120_000);
    vi.setSystemTime(Date.now() + 120_000);
    expect(sync.pauseMs).toBeUndefined();
    expect(saved()).toHaveLength(1);
    await sync.run();
    expect(graph.asked.length).toBeGreaterThan(asked);
    expect(saved()).toEqual([]);
  });

  it.each([
    ['no wait', undefined, config.pauseSeconds],
    ['a wait that is no number', 'soon', config.pauseSeconds],
    ['an absurd wait', '99999999', config.longestPauseSeconds],
  ])('bounds the wait when Graph names %s', async (_, retryAfter, seconds) => {
    vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
    graph.fail.push({ match: /IN\/messages/, status: 429, retryAfter });
    const sync = open();
    await sync.run();
    expect(sync.pauseMs).toBe(seconds * 1000);
  });

  it.each(['MailboxNotEnabledForRESTAPI', 'ErrorItemNotFound'])(
    'drops nothing while a folder answers 404 (%s)',
    async (code) => {
      graph.change('IN', mail('a'));
      graph.change('KENT', mail('k'));
      const sync = open();
      await settle(sync);
      // Moved to a folder whose feed can't be read.
      graph.change('IN', { id: 'a', '@removed': { reason: 'deleted' } });
      graph.change('KENT', mail('a'));
      for (let pass = 0; pass < 3; pass++) {
        graph.fail.push({ match: /^\/KENT\/messages/, status: 404, code });
        const run = sync.run();
        if (code === 'ErrorItemNotFound') await run;
        else await expect(run).rejects.toMatchObject({ statusCode: 404 });
        expect(index().map((line) => line[0])).toEqual(['a', 'k']);
      }
      await settle(sync);
      expect(index()).toEqual(['a: KENT UNREAD', 'k: KENT UNREAD']);
    },
  );

  it('keeps the mail of a system folder that Graph does not find for a moment', async () => {
    graph.change('SENT', mail('old', 1));
    const sync = open();
    await settle(sync);
    graph.mail.SENT = [];
    graph.fail.push({
      match: /sentitems/,
      status: 404,
      code: 'ErrorItemNotFound',
    });
    await sync.refreshFolders();
    expect(graph.fail).toEqual([]);
    expect(index()).toEqual(['old: SENT']);
    graph.fail.push({ match: /sentitems/, status: 404, code: 'MailboxNotEnabledForRESTAPI' });
    await expect(sync.refreshFolders()).rejects.toMatchObject({ statusCode: 404 });
  });

  it('reports a system folder that is refused, and keeps the others up to date', async () => {
    graph.change('IN', mail('a'));
    graph.change('KENT', mail('k'));
    const refused = { match: /^\/SENT\/messages/, status: 403, code: 'ErrorAccessDenied' };
    const sync = open();
    graph.fail.push(refused);
    await expect(sync.run()).rejects.toMatchObject({ statusCode: 403 });
    expect(index()).toEqual(['a: INBOX UNREAD', 'k: KENT UNREAD']);
    graph.change('KENT', mail('new'), { id: 'k', '@removed': { reason: 'deleted' } });
    // The second pass looks for the deleted message once more.
    for (let pass = 0; pass < 2; pass++) {
      graph.fail.push(refused);
      await expect(sync.run()).rejects.toMatchObject({ statusCode: 403 });
    }
    expect(index()).toEqual(['a: INBOX UNREAD', 'new: KENT UNREAD']);
  });

  it("leaves the person's own folder alone while it is refused, and asks again later", async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    graph.change('IN', mail('a'));
    graph.change('JOBS', mail('j'));
    graph.change('KENT', mail('k'));
    graph.fail.push({ match: /^\/JOBS\/messages/, status: 403, code: 'ErrorAccessDenied' });
    const sync = open();
    // Every pass counts as complete, so nothing hurries the next one or shows the mailbox as failing.
    for (let pass = 0; pass < config.foldersEvery; pass++)
      expect(await sync.run()).toMatchObject({ complete: true });
    expect(graph.asked.filter(({ path }) => path.startsWith('/JOBS/messages'))).toHaveLength(1);
    expect(index()).toEqual(['a: INBOX UNREAD', 'k: KENT UNREAD']);
    await sync.run();
    expect(index()).toContain('j: JOBS UNREAD');
  });

  it("files a message's categories as tags, and its importance", async () => {
    graph.change(
      'IN',
      mail('a', 1, { categories: ['Red category', 'Work'], importance: 'high' }),
      mail('b', 1, { categories: ['work'], importance: 'normal' }),
    );
    const sync = open();
    await settle(sync);
    expect(index()).toEqual([
      'a: IMPORTANT INBOX Red category UNREAD Work',
      'b: INBOX UNREAD Work',
    ]);
    graph.change('IN', { id: 'a', isRead: true });
    graph.change('IN', { id: 'b', categories: [] });
    await settle(sync);
    expect(index()).toEqual(['a: IMPORTANT INBOX Red category Work', 'b: INBOX UNREAD']);
  });

  it('forgets the number of a message that is nowhere, once its copy is dropped', async () => {
    graph.change('IN', mail('a'), mail('b'));
    const forgotten: number[][] = [];
    const sync = open(undefined, async (uids) => void forgotten.push(uids));
    await settle(sync);
    graph.change('IN', { id: 'a', '@removed': { reason: 'deleted' } });
    for (let pass = 0; pass < config.foldersEvery; pass++) await sync.run();
    expect(forgotten).toEqual([[1]]);
    expect(db.prepare('SELECT id FROM outlook_messages').all()).toEqual([{ id: 'b' }]);
  });

  it("never gives a forgotten message's number to another", async () => {
    graph.change('IN', mail('a'), mail('b'));
    const sync = open();
    await settle(sync);
    const forgotten = sync.numberOf('b');
    graph.change('IN', { id: 'b', '@removed': { reason: 'deleted' } });
    for (let pass = 0; pass < config.foldersEvery; pass++) await sync.run();
    expect(() => sync.idOf(forgotten)).toThrow();
    graph.change('IN', mail('c'));
    await settle(sync);
    expect(sync.numberOf('c')).toBeGreaterThan(forgotten);
  });

  it('reads the folders every so many passes, not each time the mailbox wakes', async () => {
    const reads = () => graph.asked.filter(({ path }) => path === '').length;
    for (let pass = 0; pass < config.foldersEvery; pass++) await open().run();
    expect(reads()).toBe(1);
    await open().run();
    expect(reads()).toBe(2);
  });

  it.each([500, 429, undefined])(
    'keeps a moved message where it was while its new folder cannot be read (%s)',
    async (status) => {
      graph.change('IN', mail('a'), mail('b'));
      const sync = open();
      await settle(sync);
      graph.move('b', 'IN', 'KENT');
      if (status) graph.fail.push({ match: /^\/KENT\/messages/, status, retryAfter: '0.01' });
      // Without a status: the connection dropped.
      else
        vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
          if (String(url).includes('/KENT/messages')) throw new TypeError('fetch failed');
          return graph.fetch(url, init);
        });
      const pass = await sync.run().catch((error: { statusCode?: number }) => error);
      expect(pass).toMatchObject(
        status === 429 ? { complete: false } : { name: expect.any(String) },
      );
      expect(index()).toEqual(['a: INBOX UNREAD', 'b: INBOX UNREAD']);
      vi.stubGlobal('fetch', graph.fetch);
      await new Promise((resolve) => setTimeout(resolve, 20));
      await settle(sync);
      expect(index()).toEqual(['a: INBOX UNREAD', 'b: KENT UNREAD']);
      // Found there without ever having been gone, so it is not taken for new mail.
      expect(store.takeNewMail()).toEqual([]);
    },
  );

  /** Runs passes until all is done; the message must be listed after each. */
  const settleListing = async (sync: OutlookSync, subject: string) => {
    for (let complete = false; !complete; ) {
      ({ complete } = await sync.run());
      expect(index().join()).toContain(`${subject}: `);
    }
  };

  it('keeps a message listed that moves to a folder made since the folders were read', async () => {
    graph.change('IN', mail('a'), mail('b'));
    const sync = open();
    await settle(sync);
    graph.children['']!.push({ id: 'NEW', displayName: 'New' });
    graph.move('b', 'IN', 'NEW');
    await settleListing(sync, 'b');
    expect(index()).toEqual(['a: INBOX UNREAD', 'b: NEW UNREAD']);
    expect(store.takeNewMail()).toEqual([]);
  });

  it('keeps a message listed that moves to a folder the pass has already read', async () => {
    graph.change('KENT', mail('k'));
    const sync = open();
    await settle(sync);
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (String(url).includes('/KENT/messages') && graph.find('k')?.folder === 'KENT')
        graph.move('k', 'KENT', 'IN');
      return graph.fetch(url, init);
    });
    await settleListing(sync, 'k');
    expect(index()).toEqual(['k: INBOX UNREAD']);
    expect(store.takeNewMail()).toEqual([]);
  });

  it('files a folder moved to Deleted Items as deleted, and forgets one that is gone', async () => {
    graph.change('KENT', mail('k'));
    graph.change('JOBS', mail('j'));
    await settle(open());
    graph.children.BIN = graph.children.JOBS!;
    graph.children.JOBS = [];
    const sync = open();
    await sync.refreshFolders();
    await settle(sync);
    expect(index()).toEqual(['j: JOBS UNREAD', 'k: TRASH UNREAD']);
    graph.children.BIN = [];
    await sync.refreshFolders();
    await settle(sync);
    expect(index()).toEqual(['j: JOBS UNREAD']);
  });
});
