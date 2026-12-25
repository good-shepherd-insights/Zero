import { FakeGraph, mail, storageOf } from '../outlook/testing/fake-graph';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MailLabelStore } from '../mail-label-store';
import type { RawCopies } from '../outlook/mailbox';
import reads from '../imap/indexed-mail.json';
import config from '../outlook/mailbox.json';
import { DatabaseSync } from 'node:sqlite';
import passes from '../outlook/sync.json';

vi.mock('../../env', () => ({ env: { MICROSOFT_CLIENT_ID: 'id', MICROSOFT_CLIENT_SECRET: 's' } }));
vi.mock('../server-utils', () => ({ withDb: vi.fn() }));
const { OutlookMailManager } = await import('./microsoft');
const { orRefusal } = await import('../outbox');

let graph: FakeGraph;
let driver: InstanceType<typeof OutlookMailManager>;
let storage: ReturnType<typeof storageOf>;
let kept: Map<number, Uint8Array>;
let raws: RawCopies;

beforeEach(() => {
  graph = new FakeGraph();
  graph.pageSize = 50;
  graph.children['']!.push(
    { id: 'DRAFTS', displayName: 'Entwürfe' },
    { id: 'ARCH', displayName: 'Archiv' },
    { id: 'JUNK', displayName: 'Junk' },
  );
  // Its id sorts before the bin's own.
  graph.children.BIN = [{ id: 'APRIL', displayName: 'Old jobs' }];
  Object.assign(graph.known, { drafts: 'DRAFTS', archive: 'ARCH', junkemail: 'JUNK' });
  vi.stubGlobal('fetch', async (input: string, init?: RequestInit) =>
    String(input).startsWith('https://login.microsoftonline.com/')
      ? Response.json({ access_token: 'token', expires_in: 3600 })
      : graph.fetch(input, init),
  );
  vi.spyOn(console, 'error').mockImplementation(() => {});
  storage = storageOf(new DatabaseSync(':memory:'));
  kept = new Map();
  raws = {
    get: async (uid) => kept.get(uid) ?? null,
    put: async (uid, raw) => void kept.set(uid, raw),
    drop: async (uids) => uids.forEach((uid) => kept.delete(uid)),
  };
  driver = new OutlookMailManager({
    auth: {
      userId: 'ann',
      email: 'ann@example.com',
      accessToken: '',
      refreshToken: 'r',
      connectionId: 'box-1',
    },
    settings: { onReplaced: async (_old, next) => next, raws },
    storage,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const sync = async () => {
  while (!(await driver.syncMailbox()).complete);
};
/** Passes until one has read the folders again, which it does every so many. */
const foldersRead = async () => {
  for (let i = 0; i < passes.foldersEvery; i++) await sync();
};
/** The subjects of a list, without "Subject ". */
const listed = async (folder: string, query?: string) => {
  const { threads } = await driver.list({ folder, query });
  const read = await Promise.all(threads.map(({ id }) => driver.get(id)));
  return read.flatMap(({ messages }) => messages.map((m) => m.subject.replace('Subject ', '')));
};
const threadOf = async (subject: string, folder = 'inbox') => {
  for (const { id } of (await driver.list({ folder })).threads)
    if ((await driver.get(id)).messages.some((m) => m.subject === `Subject ${subject}`)) return id;
  throw new Error(`${subject} is not in ${folder}`);
};
/** A search that ended before anything was found. */
const cutShort = { threads: [], nextPageToken: null, incomplete: true };
const folderIn = (id: string) => graph.find(id)?.folder;
const asked = (match: RegExp) => graph.asked.filter(({ path }) => match.test(path)).length;

it('logs a failed call with the mailbox id, and no address', async () => {
  vi.stubGlobal('fetch', async (input: string) =>
    String(input).startsWith('https://login.microsoftonline.com/')
      ? Response.json({ access_token: 'token', expires_in: 3600 })
      : Response.json(
          { error: { code: 'ErrorAccessDenied', message: 'ann@example.com may not do this' } },
          { status: 403 },
        ),
  );
  await expect(driver.listDrafts({ q: 'to:bob@example.com' })).rejects.toThrow('may not do this');
  const [title, line] = vi.mocked(console.error).mock.calls[0]!;
  expect(title).toBe('[ERROR] [Outlook Driver] Operation: listDrafts');
  expect(line).toMatchObject({
    connectionId: 'box-1',
    error: '[email] may not do this',
    statusCode: 403,
    context: { q: 'to:[email]' },
  });
  expect(JSON.stringify(line)).not.toContain('example.com');
});

describe('mail in Outlook', () => {
  it('is read from Graph once, and a draft every time', async () => {
    graph.change('IN', mail('a'));
    graph.change('DRAFTS', mail('d', 1, { isDraft: true, conversationId: 'c-a' }));
    graph.words.a = 'the text';
    await sync();
    const id = await threadOf('a');
    const thread = await driver.get(id);
    expect(thread.latest).toMatchObject({ subject: 'Subject a', unread: true });
    expect(thread.latest!.decodedBody).toContain('the text');
    expect(thread.messages.map((m) => !!m.isDraft).sort()).toEqual([false, true]);
    expect(kept.size).toBe(1);
    vi.spyOn(reads, 'maxCachedBytes', 'get').mockReturnValue(10);
    kept.clear();
    await driver.get(id);
    expect(kept.size).toBe(0);
    expect(await driver.listThreadDrafts(id)).toMatchObject([{ draftId: 'd' }]);
  });

  it('goes to Deleted Items when binned, and comes back; Trash shows the folders in it too', async () => {
    graph.change('IN', mail('a'), mail('b', 2, { conversationId: 'c-a' }));
    graph.change('SENT', mail('own', 1, { conversationId: 'c-a', isRead: true }));
    graph.change('JOBS', mail('filed', 3, { conversationId: 'c-a' }));
    graph.change('APRIL', mail('older'));
    await sync();
    const id = await threadOf('a');
    await driver.modifyLabels([id], { addLabels: ['TRASH'], removeLabels: ['INBOX'] });
    expect(['a', 'b', 'filed', 'own'].map(folderIn)).toEqual(['BIN', 'BIN', 'BIN', 'SENT']);
    const inTrash = ['a', 'b', 'filed', 'older', 'own'];
    expect((await listed('bin')).sort()).toEqual(inTrash);
    expect(await listed('inbox')).toEqual([]);
    await sync();
    expect((await listed('bin')).sort()).toEqual(inTrash);
    expect((await listed('bin', 'subject older')).sort()).toEqual(['older']);
    await driver.modifyLabels([id], { addLabels: [], removeLabels: ['TRASH'] });
    await sync();
    expect(['a', 'b', 'own', 'older'].map(folderIn)).toEqual(['IN', 'IN', 'SENT', 'APRIL']);
    expect(await listed('bin')).toEqual(['older']);
  });

  it('moves between folders, and tells a deleted or refused message from a moved one', async () => {
    graph.change('IN', mail('a'), mail('b'), mail('c'));
    await sync();
    const [a, b, c] = [await threadOf('a'), await threadOf('b'), await threadOf('c')];
    const jobs = (await driver.getUserLabels()).find(({ name }) => name === 'Jobs/Kent')!;
    // The app writes a folder's id in upper case in an address.
    expect(jobs.id).toBe(jobs.id.toUpperCase());
    await driver.modifyLabels([a], { addLabels: [jobs.id], removeLabels: [] });
    expect(await listed(jobs.id)).toEqual(['a']);
    graph.change('IN', { id: 'b', '@removed': { reason: 'deleted' } });
    graph.fail.push({ match: /messages\/c\/move/, status: 403, code: 'ErrorAccessDenied' });
    await expect(
      driver.modifyLabels([b, c], { addLabels: [], removeLabels: ['INBOX'] }),
    ).rejects.toMatchObject({ message: 'no' });
    expect(await listed('inbox')).toEqual(['c']);
    // Too many at once: asked again when Graph says.
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    graph.fail.push({ match: /messages\/c\/move/, status: 429, retryAfter: '3' });
    const moving = driver.modifyLabels([c], { addLabels: [], removeLabels: ['INBOX'] });
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(0));
    await vi.advanceTimersByTimeAsync(3000);
    await moving;
    vi.useRealTimers();
    expect(folderIn('c')).toBe('ARCH');
  });

  it('stays in the app when only the folder it should go to is gone', async () => {
    graph.change('IN', mail('a'), mail('b'));
    await sync();
    const jobs = (await driver.getUserLabels()).find(({ name }) => name === 'Jobs')!;
    const [a, b] = [await threadOf('a'), await threadOf('b')];
    graph.children['']! = graph.children['']!.filter(({ id }) => id !== 'JOBS');
    graph.change('IN', { id: 'b', '@removed': { reason: 'deleted' } });
    await expect(
      driver.modifyLabels([a, b], { addLabels: [jobs.id], removeLabels: ['INBOX'] }),
    ).rejects.toThrow('no');
    expect(await listed('inbox')).toEqual(['a']);
  });

  it.each([
    // No licence; and moved, when Graph names no mailbox but the inbox can't be found either.
    ['MailboxNotEnabledForRESTAPI', 200],
    ['ErrorItemNotFound', 404],
  ])(
    'stays when a 404 is about the mailbox (%s), and goes when it is gone',
    async (code, inbox) => {
      graph.change('IN', mail('a', 1, { categories: ['Work'] }));
      await sync();
      const id = await threadOf('a');
      const work = (await driver.getUserLabels()).find(({ name }) => name === 'Work')!;
      kept.clear();
      const actions = [
        [/messages\/a\/\$value/, () => driver.get(id)],
        [
          /messages\/a\/move/,
          () => driver.modifyLabels([id], { addLabels: ['TRASH'], removeLabels: [] }),
        ],
        [
          /messages\/a\?\$select=categories/,
          () => driver.modifyLabels([id], { addLabels: [], removeLabels: [work.id] }),
        ],
        [
          /PATCH .*messages\/a$/,
          () => driver.modifyLabels([id], { addLabels: [], removeLabels: [work.id] }),
        ],
      ] as const;
      for (const [match, act] of actions) {
        graph.fail.push({ match, status: 404, code });
        graph.fail.push({ match: /messages\/a\?\$select=id/, status: 404, code });
        if (inbox === 404) graph.fail.push({ match: /GET .*inbox/, status: 404, code });
        await expect(act()).rejects.toThrow();
        expect(graph.fail).toEqual([]);
        expect((await driver.list({ folder: 'inbox' })).threads).toHaveLength(1);
      }
      graph.change('IN', { id: 'a', '@removed': { reason: 'deleted' } });
      await driver.get(id).catch(() => {});
      expect((await driver.list({ folder: 'inbox' })).threads).toEqual([]);
    },
  );

  it('can be read without the copies, and is asked for again only after a while', async () => {
    const broken = new Error('R2 is down');
    vi.spyOn(raws, 'get').mockRejectedValue(broken);
    vi.spyOn(raws, 'put').mockRejectedValue(broken);
    graph.change('IN', mail('a'));
    await sync();
    const id = await threadOf('a');
    expect(driver.pendingThreadChanges(5)).toEqual([id]);
    graph.fail.push({ match: /messages\/a\/\$value/, status: 500 });
    await expect(driver.get(id)).rejects.toThrow();
    expect(driver.pendingThreadChanges(5)).toEqual([]);
    vi.setSystemTime(Date.now() + reads.readAgainSeconds * 1000);
    expect(driver.pendingThreadChanges(5)).toEqual([id]);
    vi.useRealTimers();
  });

  it('is deleted from spam once, however often Graph lists it', async () => {
    graph.change('JUNK', mail('j1'), mail('j2'));
    await sync();
    const page = { value: [{ id: 'j1' }, { id: 'j2' }] };
    const answer = graph.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) =>
      String(url).includes('login.microsoftonline')
        ? Response.json({ access_token: 'token', expires_in: 3600 })
        : String(url).includes('JUNK/messages?')
          ? Response.json(page)
          : answer(url, init),
    );
    expect(await driver.deleteAllSpam()).toMatchObject({ count: 2 });
    expect(graph.find('j1')).toBeUndefined();
  });

  it('is all deleted from spam, also when Graph still lists what was just deleted', async () => {
    graph.pageSize = 2;
    const junk = ['j1', 'j2', 'j3', 'j4', 'j5'];
    graph.change('JUNK', ...junk.map((id, daysAgo) => mail(id, daysAgo)));
    await sync();
    const listed = [...graph.mail.JUNK!];
    const answer = graph.fetch;
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (!String(url).includes('JUNK/messages?')) return answer(url, init);
      const now = graph.mail.JUNK;
      graph.mail.JUNK = listed;
      const page = await answer(url, init);
      graph.mail.JUNK = now;
      return page;
    });
    expect(await driver.deleteAllSpam()).toMatchObject({ count: 5 });
    expect(junk.filter((id) => graph.find(id))).toEqual([]);
  });

  it('is asked for by ids that last in every request, also those sent together', async () => {
    graph.change('IN', mail('a', 1, { categories: ['Work'] }));
    await sync();
    const id = await threadOf('a');
    const [work] = await driver.getUserLabels().then((all) => all.filter((l) => l.name === 'Work'));
    await driver.modifyLabels([id], { addLabels: ['STARRED'], removeLabels: [work!.id] });
    await driver.modifyLabels([id], { addLabels: ['TRASH'], removeLabels: ['INBOX'] });
    expect(asked(/^(GET|PATCH|POST) /)).toBeGreaterThan(3);
    expect(graph.asked.filter(({ prefer }) => !prefer?.includes('IdType="ImmutableId"'))).toEqual(
      [],
    );
  });

  it('is marked read, starred and important where it is not yet', async () => {
    graph.change('IN', mail('a'), mail('b', 2, { conversationId: 'c-a', isRead: true }));
    await sync();
    const id = await threadOf('a');
    await driver.modifyLabels([id], { addLabels: ['IMPORTANT'], removeLabels: ['UNREAD'] });
    expect(asked(/PATCH .*\/b$/)).toBe(1);
    expect(asked(/PATCH .*\/a$/)).toBe(2);
    await sync();
    expect((await driver.get(id)).latest).toMatchObject({ unread: false });
    expect((await driver.get(id)).labels.map((label) => label.id)).toContain('IMPORTANT');
  });
});

it('makes a folder in Outlook, which is listed and opens', async () => {
  await sync();
  await driver.createLabel({ name: 'Quotes' });
  const quotes = (await driver.getUserLabels()).find(({ name }) => name === 'Quotes')!;
  expect(await listed(quotes.id)).toEqual([]);
  graph.change('NEW-Quotes', mail('a'));
  await sync();
  expect(await listed(quotes.id)).toEqual(['a']);
});

describe('a tag on Outlook mail', () => {
  const tag = async (name: string) => {
    await driver.createLabel({ name }, { kind: 'tag' });
    return (await driver.getUserLabels()).find((label) => label.name === name)!.id;
  };
  const categories = (id: string) =>
    (graph.find(id)!.message as { categories?: string[] }).categories;

  it('keeps every category the person set, and one set in Outlook at the same moment', async () => {
    graph.change('IN', mail('a', 1, { categories: ['Red category'] }));
    await sync();
    const id = await threadOf('a');
    const invoices = await tag('Invoices');
    let first = true;
    graph.meanwhile = ({ method }) => {
      if (method !== 'PATCH' || !first) return;
      first = false;
      const { message } = graph.find('a')!;
      graph.change('IN', { ...message, categories: ['Red category', 'Urgent'] } as never);
    };
    expect(await driver.applyTagLabels([id], [invoices, 'Loose'], [])).toEqual({
      unsupported: ['Loose'],
    });
    expect(categories('a')).toEqual(['Red category', 'Urgent', 'Invoices']);
    await driver.applyTagLabels([id], [], [invoices]);
    expect(categories('a')).toEqual(['Red category', 'Urgent']);
  });

  it('is given up, with an error, when the message never stands still', async () => {
    graph.change('IN', mail('a', 1, { categories: ['Red category'] }));
    await sync();
    const id = await threadOf('a');
    const invoices = await tag('Invoices');
    let changes = 0;
    graph.meanwhile = ({ method }) => {
      if (method !== 'PATCH') return;
      const { message } = graph.find('a')!;
      graph.change('IN', { ...message, categories: [`Mine ${++changes}`] } as never);
    };
    await expect(driver.applyTagLabels([id], [invoices], [])).rejects.toThrow();
    expect(changes).toBe(config.tries);
    expect(categories('a')).toEqual([`Mine ${changes}`]);
  });

  it('is renamed and deleted on mail older than the import too', async () => {
    graph.change('IN', mail('a', 1, { categories: ["Ann's"] }));
    graph.old.IN = [mail('ancient', 400, { categories: ['Red category', "Ann's"] })];
    await sync();
    const anns = await tag("Ann's");
    await driver.updateLabel(anns, { name: 'Bills' });
    expect([categories('a'), categories('ancient')]).toEqual([
      ['Bills'],
      ['Red category', 'Bills'],
    ]);
    await driver.deleteLabel(anns);
    expect([categories('a'), categories('ancient')]).toEqual([[], ['Red category']]);
  });

  it('becomes one with the tag that has its new name', async () => {
    graph.change('IN', mail('a', 1, { categories: ['Invoices', 'Bills'] }));
    graph.change('IN', mail('b', 1, { categories: ['Invoices'] }));
    await sync();
    const [invoices, bills] = [await tag('Invoices'), await tag('Bills')];
    await driver.updateLabel(invoices, { name: 'bills' });
    expect([categories('a'), categories('b')]).toEqual([['Bills'], ['Bills']]);
    expect((await driver.getUserLabels()).map(({ id }) => id)).not.toContain(invoices);
    const { labels } = await driver.get(await threadOf('b'));
    expect(labels.map(({ id }) => id)).toContain(bills);
  });

  it('is left as it is when too many messages have it, or Graph will not say', async () => {
    vi.spyOn(config, 'taggedMax', 'get').mockReturnValue(1);
    graph.change('IN', mail('a', 1, { categories: ['Bills'] }));
    graph.old.IN = [mail('ancient', 400, { categories: ['Bills'] })];
    await sync();
    const bills = await tag('Bills');
    const refused = { refused: 'labelOnTooMany', params: { name: 'Bills', max: 1 } };
    expect(await driver.updateLabel(bills, { name: 'New' })).toEqual(refused);
    expect(await driver.deleteLabel(bills)).toEqual(refused);
    graph.fail.push({ match: /categories\/any/, status: 400 });
    await expect(driver.deleteLabel(bills)).rejects.toThrow('no');
    expect([categories('a'), categories('ancient')]).toEqual([['Bills'], ['Bills']]);
    expect((await driver.getLabel(bills)).name).toBe('Bills');
  });

  it('survives a sync, as does a snooze, and is renamed and deleted in Outlook too', async () => {
    graph.change('IN', mail('a', 1, { categories: ['Red category'] }));
    await sync();
    const id = await threadOf('a');
    const invoices = await tag('Invoices');
    await driver.applyTagLabels([id], [invoices], []);
    // As the mailbox keeps them: Outlook's labels per message, a snooze beside them.
    const labels = new MailLabelStore(storage);
    labels.initialize();
    const imported = async () => {
      const { messages } = await driver.get(id);
      labels.importMessages(
        id,
        messages.map((m) => ({ id: m.id, labels: m.tags.map((one) => one.id) })),
      );
      return labels.threadLabels(id);
    };
    await imported();
    labels.setSyntheticThreadLabels(id, ['SNOOZED'], []);
    await driver.modifyLabels([id], { addLabels: [], removeLabels: ['INBOX'] });
    await sync();
    expect(await imported()).toEqual(expect.arrayContaining(['SNOOZED', 'ARCHIVE', invoices]));

    await driver.updateLabel(invoices, { name: 'Bills' });
    expect(categories('a')).toEqual(['Red category', 'Bills']);
    await sync();
    expect((await driver.getLabel(invoices)).name).toBe('Bills');
    expect((await driver.get(id)).labels.map((label) => label.id)).toContain(invoices);
    await driver.deleteLabel(invoices);
    expect(categories('a')).toEqual(['Red category']);
  });
});

describe('what the app does not have of a folder', () => {
  it('is told by counting emails, not conversations', async () => {
    // One conversation of three emails.
    const more = { conversationId: 'c-a' };
    graph.change('IN', mail('a'), mail('b', 2, more), mail('c', 3, more));
    await sync();
    expect((await driver.list({ folder: 'inbox' })).threads).toHaveLength(1);
    expect(await driver.folderState('inbox')).toEqual({});
    graph.old.IN = [mail('ancient', 400, more)];
    await driver.syncMailbox();
    expect(await driver.folderState('inbox')).toEqual({});
    await foldersRead();
    expect(await driver.folderState('inbox')).toEqual({ older: true });
    expect(await driver.folderState('sent')).toEqual({});
    expect(await driver.folderState('snoozed')).toEqual({});
  });

  it('stays the same while mail is deleted or arrives', async () => {
    graph.change('IN', mail('a'), mail('b'));
    await sync();
    await driver.delete(await threadOf('a'));
    expect(await driver.folderState('inbox')).toEqual({});
    graph.change('IN', { id: 'b', '@removed': { reason: 'deleted' } });
    graph.old.IN = [mail('ancient', 400)];
    await foldersRead();
    expect(await driver.folderState('inbox')).toEqual({ older: true });
    graph.change('IN', mail('new', 0));
    await sync();
    expect(await driver.folderState('inbox')).toEqual({ older: true });
  });

  it('is what is newer when the folder could not be read for a while', async () => {
    await sync();
    const start = Date.now();
    const now = vi.spyOn(Date, 'now');
    const read = async (minutes: number) => {
      now.mockReturnValue(start + minutes * 60_000);
      graph.fail = [{ match: /^\/IN\/messages/, status: 500 }];
      await driver.syncMailbox().catch(() => {});
    };
    await read(59);
    expect(await driver.folderState('inbox')).toEqual({});
    await read(61);
    const { stuckSince } = await driver.folderState('inbox');
    expect(Math.abs(Date.parse(stuckSince!) - start)).toBeLessThan(5000);
    expect(await driver.folderState('sent')).toEqual({});
    await sync();
    expect(await driver.folderState('inbox')).toEqual({});
  });
});

describe('a search in Outlook', () => {
  beforeEach(async () => {
    graph.change('IN', mail('new', 1));
    graph.old.IN = [mail('ancient', 400), mail('older', 200)];
    graph.words = { ancient: 'boat trip', older: 'boat', new: 'boat' };
    await sync();
  });

  it('finds mail older than the import, which can then be opened and filed', async () => {
    expect(await listed('inbox')).toEqual(['new']);
    expect(await listed('inbox', 'boat')).toEqual(['new', 'older', 'ancient']);
    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString().slice(0, 10);
    expect(await listed('inbox', `boat before:${day(100)}`)).toEqual(['older', 'ancient']);
    expect(await listed('inbox', `after:${day(300)} before:${day(100)}`)).toEqual(['older']);
    expect(await listed('inbox', 'boat is:read')).toEqual([]);
    const id = await threadOf('ancient');
    await driver.modifyLabels([id], { addLabels: ['TRASH'], removeLabels: ['INBOX'] });
    expect(folderIn('ancient')).toBe('BIN');
    // Found again after it was moved in Outlook, it is only where it was found.
    graph.move('older', 'IN', 'KENT');
    expect(await listed('inbox', 'in:Jobs/Kent boat')).toEqual(['older']);
    expect(await listed('inbox')).toEqual(['new']);
  });

  it('reports only what changed since the index last had it', async () => {
    const changed = async (query = 'boat') => {
      driver.acknowledgeThreadChanges(driver.pendingThreadChanges(99));
      await driver.list({ folder: 'inbox', query });
      return driver.pendingThreadChanges(99);
    };
    // Mail to yourself is one email with two dates.
    const own = { internetMessageId: '<own@example.com>', conversationId: 'c-own' };
    graph.old.IN!.push(mail('own', 300, own));
    graph.old.SENT = [mail('own-sent', 301, own)];
    Object.assign(graph.words, { own: 'boat', 'own-sent': 'boat' });
    // The feed brought `new`.
    expect(await changed()).toHaveLength(3);
    expect(await changed()).toEqual([]);
    expect(await changed('in:sent boat')).toHaveLength(1);
    expect(await changed()).toEqual([]);
    expect(await changed('in:sent boat')).toEqual([]);

    const [ancient, older] = [graph.find('ancient')!.message, graph.find('older')!.message];
    const threadOfOlder = await threadOf('older');
    for (const change of [
      { isRead: true },
      { flag: { flagStatus: 'flagged' } },
      { categories: ['Bills'] },
      { subject: 'Subject boat' },
      { receivedDateTime: ancient.receivedDateTime },
    ]) {
      Object.assign(older, change);
      expect(await changed()).toEqual([threadOfOlder]);
      expect(await changed()).toEqual([]);
    }
    // Who a draft is to, or its text, changed in Outlook.
    const draft = { isDraft: true, lastModifiedDateTime: '2020-01-01T10:00:00Z' };
    graph.old.DRAFTS = [mail('draft', 300, draft)];
    graph.words.draft = 'boat';
    expect(await changed('in:drafts boat')).toHaveLength(1);
    expect(await changed('in:drafts boat')).toEqual([]);
    Object.assign(graph.old.DRAFTS[0]!, { lastModifiedDateTime: '2020-01-01T11:00:00Z' });
    expect(await changed('in:drafts boat')).toHaveLength(1);
    expect(await changed('in:drafts boat')).toEqual([]);
    graph.move('older', 'IN', 'KENT');
    expect(await changed('in:Jobs/Kent boat')).toEqual([threadOfOlder]);
    expect(await changed('in:Jobs/Kent boat')).toEqual([]);
    await sync();
    driver.acknowledgeThreadChanges(driver.pendingThreadChanges(99));
    await sync();
    expect(driver.pendingThreadChanges(99)).toEqual([]);
  });

  it('puts no mail in the index that does not fit', async () => {
    expect(await listed('inbox', 'boat newer_than:7d')).toEqual(['new']);
    expect(await listed('inbox')).toEqual(['new']);
  });

  it('goes on where the last page ended, and nowhere but to Graph', async () => {
    graph.pageSize = 1;
    const seen = [];
    let pageToken: string | undefined;
    do {
      const page = await driver.list({ folder: 'inbox', query: 'boat', maxResults: 1, pageToken });
      seen.push(...page.threads.map(({ id }) => id));
      pageToken = page.nextPageToken ?? undefined;
      expect(page.incomplete).toBeUndefined();
    } while (pageToken);
    expect(new Set(seen).size).toBe(3);
    pageToken = JSON.stringify({ at: 0, seen: 0, cut: false, link: 'https://evil.example/x' });
    await expect(driver.list({ folder: 'inbox', query: 'boat', pageToken })).rejects.toThrow();
    expect(asked(/evil/)).toBe(0);
  });

  it('fails when Graph refuses it, and says it was cut short when Graph is too slow', async () => {
    graph.fail.push({ match: /\$search/, status: 400, code: 'BadRequest' });
    await expect(driver.list({ folder: 'inbox', query: 'boat' })).rejects.toThrow();
    vi.spyOn(config, 'searchSeconds', 'get').mockReturnValue(0.01);
    vi.stubGlobal(
      'fetch',
      (_: string, { signal }: RequestInit) =>
        new Promise((_done, fail) =>
          signal!.addEventListener('abort', () => fail(signal!.reason as Error)),
        ),
    );
    expect(await driver.list({ folder: 'inbox', query: 'boat' })).toEqual(cutShort);
  });

  it('keeps what it found before Graph became too slow', async () => {
    graph.pageSize = 1;
    vi.spyOn(config, 'searchSeconds', 'get').mockReturnValue(0.05);
    let asks = 0;
    vi.stubGlobal('fetch', (input: string, init: RequestInit) => {
      if (String(input).startsWith('https://login.')) return Response.json({ access_token: 't' });
      if (asks++ < 1) return graph.fetch(input, init);
      return new Promise((_done, fail) =>
        init.signal!.addEventListener('abort', () => fail(init.signal!.reason as Error)),
      );
    });
    const found = await driver.list({ folder: 'inbox', query: 'boat' });
    expect(found).toMatchObject({ threads: [{}], nextPageToken: null, incomplete: true });
  });

  it("says so when it stopped at Graph's limit, also if nothing fitted until then", async () => {
    vi.spyOn(config, 'searchedMax', 'get').mockReturnValue(3);
    const some = await driver.list({ folder: 'inbox', query: 'boat newer_than:7d' });
    expect(some).toMatchObject({ threads: [{}], nextPageToken: null, incomplete: true });
    expect(await driver.list({ folder: 'inbox', query: 'boat older_than:2y' })).toEqual(cutShort);
  });

  it('leaves out what must not be in a mail, also when only its text has it', async () => {
    expect(await listed('inbox', 'boat -trip')).toEqual(['new', 'older']);
    expect(asked(/\$search="boat NOT trip"/)).toBe(1);
  });

  it('names what it cannot apply, instead of listing the folder', async () => {
    const before = graph.asked.length;
    for (const [query, ...ignoredOperators] of [
      ['---', 'text'],
      ['boat filename:pdf', 'filename'],
      ['boat -larger:5m', 'larger'],
    ])
      expect(await driver.list({ folder: 'inbox', query })).toEqual({
        threads: [],
        nextPageToken: null,
        ignoredOperators,
      });
    expect(graph.asked.length).toBe(before);
  });

  it('finds nothing for words OR labels, which Graph cannot answer, and says it was cut short', async () => {
    const before = graph.asked.length;
    expect(await driver.list({ folder: 'inbox', query: 'boat OR is:unread' })).toEqual(cutShort);
    expect(graph.asked.length).toBe(before);
  });
});

describe('mail sent from Outlook', () => {
  const outgoing = {
    to: [{ email: 'bo@example.com' }],
    subject: 'Subject sent',
    message: '<p>Hi</p>',
    attachments: [],
    headers: {},
  };

  it('is in Sent once', async () => {
    await sync();
    await driver.create(outgoing);
    await sync();
    await sync();
    expect(await listed('sent')).toEqual(['sent']);
    expect(driver.takeNewMailThreads()).toEqual([]);
  });

  it('answers the message in Outlook that the app shows', async () => {
    graph.change('IN', mail('a'));
    await sync();
    const { latest } = await driver.get(await threadOf('a'));
    graph.fail.push({ match: /createReply/, status: 400 });
    await expect(driver.create({ ...outgoing, replyToMessageId: latest!.id })).rejects.toThrow();
    expect(asked(/messages\/a\/createReply$/)).toBe(1);
  });

  it('is in Sent once, and no longer a draft, when it was a draft', async () => {
    graph.change('DRAFTS', mail('d', 1, { isDraft: true }));
    await sync();
    await driver.sendDraft('d', outgoing);
    await sync();
    expect(await listed('sent')).toHaveLength(1);
    expect(await listed('draft')).toEqual([]);
  });

  describe('with a header that Graph takes only in a whole message', () => {
    const optOut = { 'List-Unsubscribe': '<https://example.com/u>' };

    it('goes out as MIME with the header, and is in Sent once', async () => {
      await sync();
      await driver.create({ ...outgoing, message: '<p>Grüße</p>\n<p>Bo</p>', headers: optOut });
      expect(graph.mimes).toHaveLength(1);
      const [mime] = graph.mimes;
      expect(mime).toMatch(/^From: .*ann@example\.com.*\r$/m);
      expect(mime).toMatch(/^To: .*bo@example\.com.*\r$/m);
      expect(mime).toContain('\r\nList-Unsubscribe: <https://example.com/u>\r\n');
      expect(mime).toContain('Grüße');
      expect(mime).not.toMatch(/[^\r]\n/);
      await sync();
      expect(await listed('sent')).toEqual(['sent']);
    });

    it('names the message it answers, unless the email already does', async () => {
      graph.change('IN', mail('a'));
      await sync();
      const { latest } = await driver.get(await threadOf('a'));
      const reply = { ...outgoing, replyToMessageId: latest!.id };
      await driver.create({ ...reply, headers: { ...optOut, 'In-Reply-To': '' } });
      await driver.create({
        ...reply,
        headers: { ...optOut, 'in-reply-to': '<b@example.com>', references: '<c@example.com>' },
      });
      await driver.create({ ...reply, isForward: true, headers: optOut });
      const named = graph.mimes.map((mime) =>
        mime.match(/^(In-Reply-To|References): .*(?=\r$)/gim),
      );
      expect(named).toEqual([
        ['In-Reply-To: <a@example.com>', 'References: <a@example.com>'],
        ['in-reply-to: <b@example.com>', 'references: <c@example.com>'],
        null,
      ]);
      expect(asked(/create(Reply|Forward)/)).toBe(0);
    });

    it('says it was not sent when it has nobody in To', async () => {
      const mail = { ...outgoing, to: [], bcc: outgoing.to, headers: optOut };
      expect(await orRefusal(driver.create(mail), async () => null)).toMatchObject({
        notSent: 'providerRefused',
      });
      expect(asked(/sendMail/)).toBe(0);
    });

    it('is no longer a draft once sent, and still one when it was refused', async () => {
      graph.change('DRAFTS', mail('d', 1, { isDraft: true }));
      await sync();
      graph.fail.push({ match: /sendMail/, status: 503 });
      await expect(driver.sendDraft('d', { ...outgoing, headers: optOut })).rejects.toThrow();
      expect(asked(/sendMail/)).toBe(1);
      expect(folderIn('d')).toBe('DRAFTS');
      await driver.sendDraft('d', { ...outgoing, headers: optOut });
      expect(graph.mimes).toHaveLength(1);
      expect(folderIn('d')).toBeUndefined();
    });

    it('is sent even when its draft cannot be removed', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      graph.change('DRAFTS', mail('d', 1, { isDraft: true }));
      graph.fail.push({ match: /messages\/d$/, status: 400 });
      await driver.sendDraft('d', { ...outgoing, headers: optOut });
      expect(graph.mimes).toHaveLength(1);
    });
  });

  it('goes out as before without one, an answer too', async () => {
    graph.change('IN', mail('a'));
    await sync();
    const { latest } = await driver.get(await threadOf('a'));
    await driver.create({ ...outgoing, headers: { 'X-Ours': '1', 'List-Unsubscribe': '' } });
    expect(asked(/sendMail/)).toBe(1);
    graph.fail.push({ match: /createReply/, status: 400 });
    const headers = { 'In-Reply-To': '<a@example.com>', References: '<a@example.com>' };
    await expect(
      driver.create({ ...outgoing, headers, replyToMessageId: latest!.id }),
    ).rejects.toThrow();
    expect(asked(/createReply/)).toBe(1);
    expect(graph.mimes).toEqual([]);
  });
});
