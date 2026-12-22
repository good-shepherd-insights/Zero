import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from '@microsoft/microsoft-graph-client';
import type { LabelStorage } from '../mail-label-store';
import { ImapIndexStore } from '../imap/imap-store';
import { messageTags } from '../imap/message-tags';
import { DatabaseSync } from 'node:sqlite';
import { OutlookSync } from './sync';
import config from './sync.json';

type Mail = { id: string; conversationId?: string; receivedDateTime?: string; isRead?: boolean };
type Entry =
  | Mail
  | { id: string; categories: string[] }
  | { id: string; '@removed': { reason: string } };

const DAY = 86_400_000;
const mail = (id: string, daysAgo = 1, more: Partial<Mail> & Record<string, unknown> = {}) => ({
  id,
  conversationId: `c-${id}`,
  internetMessageId: `<${id}@example.com>`,
  subject: `Subject ${id}`,
  receivedDateTime: new Date(Date.now() - daysAgo * DAY).toISOString(),
  isRead: false,
  isDraft: false,
  flag: { flagStatus: 'notFlagged' },
  ...more,
});

/** Microsoft Graph's folders and change feeds: links hold a folder and a place in its feed. */
class FakeGraph {
  pageSize = 2;
  children: Record<string, { id: string; displayName: string }[]> = {
    '': [
      { id: 'IN', displayName: 'Posteingang' },
      { id: 'SENT', displayName: 'Gesendet' },
      { id: 'BIN', displayName: 'Papierkorb' },
      { id: 'OUT', displayName: 'Postausgang' },
      { id: 'JOBS', displayName: 'Jobs' },
    ],
    JOBS: [{ id: 'KENT', displayName: 'Kent' }],
  };
  known: Record<string, string> = {
    inbox: 'IN',
    sentitems: 'SENT',
    deleteditems: 'BIN',
    outbox: 'OUT',
  };
  mail: Record<string, Mail[]> = {};
  feed: Record<string, Entry[]> = {};
  /** Answers instead of the next matching request, once each. */
  fail: { match: RegExp; status: number; code?: string; retryAfter?: string }[] = [];
  asked: { path: string; prefer: string | null }[] = [];

  change(folder: string, ...entries: Entry[]) {
    (this.feed[folder] ??= []).push(...entries);
    const ids = new Set(entries.map(({ id }) => id));
    this.mail[folder] = [
      ...(this.mail[folder] ?? []).filter(({ id }) => !ids.has(id)),
      ...entries.filter((entry): entry is Mail => 'conversationId' in entry),
    ];
  }
  move(id: string, from: string, to: string) {
    const moved = this.mail[from]!.find((m) => m.id === id)!;
    this.change(from, { id, '@removed': { reason: 'deleted' } });
    this.change(to, moved);
  }

  fetch = async (input: string | Request, init?: RequestInit) => {
    const url = new URL(String(typeof input === 'string' ? input : input.url));
    const path = decodeURIComponent(url.pathname.replace('/v1.0/me/mailFolders', ''));
    this.asked.push({
      path: path + decodeURIComponent(url.search),
      prefer: new Headers(init?.headers).get('prefer'),
    });
    const failing = this.fail.findIndex(({ match }) => match.test(this.asked.at(-1)!.path));
    if (failing >= 0) {
      const [{ status, code, retryAfter }] = this.fail.splice(failing, 1) as [FakeGraph['fail'][0]];
      return Response.json(
        { error: { code, message: 'no' } },
        { status, headers: retryAfter ? { 'Retry-After': retryAfter } : {} },
      );
    }
    const [, folder = '', kind] = path.split('/');
    const token = url.searchParams.get('$skiptoken') ?? url.searchParams.get('$deltatoken');
    const link = (name: string, value: string) =>
      `https://graph.microsoft.com/v1.0/me/mailFolders/${folder}/messages/delta?$${name}=${value}`;
    if (kind === 'messages') {
      // `list:<at>:<feed length when it began>`, or `feed:<at>`.
      const [what, at, began] = (token ?? `list:0:${this.feed[folder]?.length ?? 0}`).split(':');
      const all: Entry[] = (what === 'list' ? this.mail[folder] : this.feed[folder]) ?? [];
      const end = Number(at) + this.pageSize;
      const value = all.slice(Number(at), end);
      if (end < all.length)
        return Response.json({
          value,
          '@odata.nextLink': link('skiptoken', `${what}:${end}${began ? `:${began}` : ''}`),
        });
      const next = what === 'list' ? began : all.length;
      return Response.json({ value, '@odata.deltaLink': link('deltatoken', `feed:${next}`) });
    }
    if (folder && !kind)
      return this.known[folder]
        ? Response.json({ id: this.known[folder] })
        : Response.json({ error: { code: 'ErrorItemNotFound', message: 'no' } }, { status: 404 });
    return Response.json({
      value: (this.children[folder] ?? []).map((f) => ({
        ...f,
        childFolderCount: this.children[f.id]?.length ?? 0,
      })),
    });
  };
}

let graph: FakeGraph;
let db: DatabaseSync;
let store: ImapIndexStore;
const open = (login = async () => 'token', onForgotten?: (uids: number[]) => Promise<void>) => {
  const storage: LabelStorage = {
    exec: (query, ...args) => {
      const statement = db.prepare(query);
      return /^\s*(SELECT|PRAGMA)/i.test(query)
        ? (statement.all(...args) as Record<string, string | number | null>[])
        : (statement.run(...args), []);
    },
    transaction: (fn) => fn(),
  };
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
    for (let i = 0; i < 9; i++) await open().run();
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

  it('reports a system folder that is refused, and keeps the others up to date', async () => {
    graph.change('IN', mail('a'));
    graph.change('KENT', mail('k'));
    const refused = { match: /^\/SENT\/messages/, status: 403, code: 'ErrorAccessDenied' };
    const sync = open();
    graph.fail.push(refused);
    await expect(sync.run()).rejects.toMatchObject({ statusCode: 403 });
    expect(index()).toEqual(['a: INBOX UNREAD', 'k: KENT UNREAD']);
    graph.change('KENT', mail('new'), { id: 'k', '@removed': { reason: 'deleted' } });
    graph.fail.push(refused);
    await expect(sync.run()).rejects.toMatchObject({ statusCode: 403 });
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

  it('files a folder moved to Deleted Items as deleted, and forgets one that is gone', async () => {
    graph.change('KENT', mail('k'));
    graph.change('JOBS', mail('j'));
    await settle(open());
    graph.children.BIN = graph.children.JOBS!;
    graph.children.JOBS = [];
    await settle(open());
    expect(index()).toEqual(['j: JOBS UNREAD', 'k: TRASH UNREAD']);
    graph.children.BIN = [];
    await settle(open());
    expect(index()).toEqual(['j: JOBS UNREAD']);
  });
});
