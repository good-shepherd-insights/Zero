import { GmailQuotaDeferredError } from '../../lib/gmail-quota-error';
import type { MailHistoryStore } from '../../lib/mail-history-store';
import { loadGmailInlineAsset } from '../../lib/gmail-inline-asset';
import { CloudflareMailManager } from '../../lib/driver/cloudflare';
import { GmailQuotaStore } from '../../lib/gmail-quota-store';
import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';

/** The parts of the Agents SDK the mailbox runs on; its storage below is real SQLite. */
class FakeAgent {
  constructor(
    public ctx: { storage: { sql: { exec: (query: string, ...args: unknown[]) => unknown } } },
    public env: unknown,
  ) {}
  get name() {
    return 'box';
  }
  sql(parts: TemplateStringsArray, ...args: unknown[]) {
    return this.ctx.storage.sql.exec(parts.join('?'), ...args);
  }
  getSchedules() {
    return [];
  }
  async schedule() {}
  async cancelSchedule() {}
  async getQueues() {
    return [];
  }
  async queue() {}
}
vi.mock('cloudflare:workers', () => ({ RpcTarget: class {}, env: {} }));
vi.mock('agents', () => ({ Agent: FakeAgent }));
vi.mock('@cloudflare/ai-chat', () => ({ AIChatAgent: FakeAgent }));
/** The mailbox's own tables, as its class declares them. */
const tables: string[] = [];
vi.mock('dormroom', () => ({
  Migratable:
    ({ migrations }: { migrations: Record<number, string[]> }) =>
    (target: unknown) => {
      tables.push(...Object.values(migrations).flat());
      return target;
    },
  Queryable: () => (target: unknown) => target,
  Transfer: class {},
}));
vi.mock('./tools', () => ({ tools: vi.fn(), otherMailboxTools: vi.fn() }));
vi.mock('../../env', () => ({ env: {} }));
const letter = (body: string) => ({ from: 'Ann B.', subject: `About ${body}`, body });
const writeLetters = vi.fn(async () => [1, 2].map((n) => letter(`first ${n}`)));
vi.mock('../../lib/practice/write', () => ({ writeLetters: () => writeLetters() }));
const getZeroAgent = vi.fn();
vi.mock('../../lib/server-utils', () => ({
  getZeroAgent,
  getZeroSocketAgent: vi.fn(),
  withDb: vi.fn(),
  withFreshDb: vi.fn(),
}));
const { ZeroDriver } = await import('.');
const { DriverRpcDO } = await import('./rpc');
const { openPendingMailbox } = await import('../../lib/cloudflare-mail/open-mailbox');

const mailbox = () => {
  const db = new DatabaseSync(':memory:');
  const files = new Map<string, string>();
  const kept = new Map<string, unknown>();
  const blobs = new Map<string, Uint8Array>();
  const exec = (query: string, ...args: (string | number | null)[]) => {
    const statement = db.prepare(query);
    const rows = /^\s*(SELECT|PRAGMA)|RETURNING/i.test(query)
      ? (statement.all(...args) as Record<string, string | number | null>[])
      : (statement.run(...args), []);
    return Object.assign(rows, { toArray: () => rows });
  };
  tables.forEach((statement) => exec(statement));
  const box = new ZeroDriver(
    {
      id: {},
      storage: {
        sql: { exec },
        transactionSync: (run: () => unknown) => run(),
        get: async (key: string) => kept.get(key),
        put: async (key: string, value: unknown) => kept.set(key, value),
        delete: async (key: string) => kept.delete(key),
      },
      waitUntil: () => {},
    } as never,
    {
      THREADS_BUCKET: {
        put: async (key: string, value: string) => files.set(key, value),
        get: async (key: string) => files.has(key) && { text: async () => files.get(key) },
        delete: async (key: string) => files.delete(key),
      },
      DISABLE_WORKFLOWS: 'true',
    } as never,
  );
  const driver = new CloudflareMailManager(
    {
      auth: { userId: 'u', accessToken: '', refreshToken: '', email: 'me@biz.test' },
      storage: { exec, transaction: (run: () => void) => run() },
      settings: {
        connectionId: 'box',
        address: 'me@biz.test',
        displayName: 'Me',
        pauseRule: () => undefined,
        searchBackfill: { batch: 25, intervalMs: 0, attempts: 3 },
      },
    } as never,
    {
      blobs: {
        get: async (key: string) => blobs.get(key) ?? null,
        put: async (key: string, value: Uint8Array) => void blobs.set(key, value),
        delete: async (key: string) => void blobs.delete(key),
      },
      transport: {},
    } as never,
  );
  // The warm-up would sign in to a database; the driver is already here.
  Object.assign(box, { driver, retryMailboxSync: async () => {} });
  return box;
};

it('files practice mail once, also when it was binned or archived before sign-up is finished again', async () => {
  const box = mailbox();
  getZeroAgent.mockResolvedValue(new DriverRpcDO(box, 'box'));
  const mine = [{ id: 'box', address: 'me@biz.test' }];
  const db = {
    select: () => ({ from: () => ({ innerJoin: () => ({ where: async () => mine }) }) }),
  };
  const finish = () =>
    openPendingMailbox((run) => run(db as never), {} as never, {
      userId: 'u',
      address: 'me@biz.test',
      domain: 'biz.test',
    });
  const all = async () => {
    const { threads } = await box.list({ folder: '' });
    const read = await Promise.all(threads.map(({ id }) => box.getThread(id)));
    return read.map(({ messages }) => messages[0]!.subject).sort();
  };
  const inFolder = async (folder: string) => (await box.list({ folder })).threads.map((t) => t.id);

  await finish();
  expect(await all()).toEqual(['About first 1', 'About first 2']);
  const [binned, archived] = await inFolder('inbox');
  await box.modifyLabels([binned!], ['TRASH'], ['INBOX']);
  await box.modifyLabels([archived!], [], ['INBOX']);
  // The sync that follows a move in the app.
  await box.runImapSync();
  expect([await inFolder('bin'), await inFolder('archive')]).toEqual([[binned], [archived]]);

  writeLetters.mockResolvedValue([1, 2].map((n) => letter(`second ${n}`)));
  await finish();
  expect(await all()).toEqual(['About first 1', 'About first 2']);
  expect(await inFolder('inbox')).toEqual([]);
  expect(writeLetters).toHaveBeenCalledTimes(1);
});

it('says when a thread is still being imported, and marks only the thread when the provider has none', async () => {
  const box = mailbox();
  getZeroAgent.mockResolvedValue(new DriverRpcDO(box, 'box'));
  const db = {
    select: () => ({
      from: () => ({
        innerJoin: () => ({ where: async () => [{ id: 'box', address: 'me@biz.test' }] }),
      }),
    }),
  };
  await openPendingMailbox((run) => run(db as never), {} as never, {
    userId: 'u',
    address: 'me@biz.test',
    domain: 'biz.test',
  });
  const [stored] = (await box.list({ folder: '' })).threads;
  const read = (id: string) => box.getThread(id);
  const internals = box as unknown as {
    env: { THREADS_BUCKET: { delete: (key: string) => Promise<unknown> } };
    getThreadKey: (id: string) => string;
    driver: { get: (id: string) => Promise<unknown> };
    historyStore: MailHistoryStore;
  };

  const kept = await read(stored!.id);
  expect(kept.importing).toBeUndefined();
  const [message] = kept.messages;

  // Stored row, but its copy is missing: imported again.
  await internals.env.THREADS_BUCKET.delete(internals.getThreadKey(stored!.id));
  expect((await read(stored!.id)).importing).toBe(true);
  expect((await read(stored!.id)).importBlocked).toBeUndefined();

  // Never stored: imported, until the provider says it has no such thread.
  expect(await read('elsewhere')).toMatchObject({ messages: [], importing: true });
  await box.syncThread({ threadId: 'elsewhere' });
  expect(await read('elsewhere')).toMatchObject({ messages: [] });
  expect((await read('elsewhere')).importing).toBeUndefined();

  // The provider refused it: still not stored, but nothing brings it any more.
  const { historyStore } = internals;
  historyStore.enqueue('refused');
  historyStore.deferJob('refused', String(historyStore.job(Date.now())!.version), 0, true);
  expect(await read('refused')).toMatchObject({ importing: true, importBlocked: true });
  historyStore.retry();
  expect((await read('refused')).importBlocked).toBeUndefined();

  // Its message moved to another conversation (an IMAP merge): it still shows there.
  const holding = (id: string) => (thread: string) =>
    Promise.resolve(
      thread === id
        ? { messages: [message], latest: message, hasUnread: false, totalReplies: 1, labels: [] }
        : { messages: [], hasUnread: false, totalReplies: 0, labels: [] },
    );
  internals.driver.get = holding('merged');
  await box.syncThread({ threadId: stored!.id });
  await box.syncThread({ threadId: 'merged' });
  expect((await read('merged')).messages.map(({ id }) => id)).toEqual([message!.id]);

  // A thread marked gone that comes back is shown again.
  internals.driver.get = holding(stored!.id);
  await box.syncThread({ threadId: stored!.id });
  const back = await read(stored!.id);
  expect(back.messages.map(({ id }) => id)).toEqual([message!.id]);
  expect(back.importing).toBeUndefined();
});

it('while mail comes in, every open window shares one reading of how far it is', async () => {
  const box = mailbox();
  const { historyStore } = Object.assign(box, {
    agent: { broadcastChatMessage: async () => {} },
    // Signing in reads the database.
    setupAuth: async () => {},
    driver: {
      getMailboxHistoryId: async () => '1',
      listMailboxThreadIds: async () => ({ ids: ['a', 'b', 'c'], nextPageToken: null }),
      get: async () => {
        throw Object.assign(new Error('Forbidden'), { code: 403 });
      },
    },
  }) as unknown as { historyStore: MailHistoryStore };
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const readings = vi.spyOn(historyStore, 'importProgress');
  await box.runMailboxHistory();
  expect(await box.syncProgress()).toMatchObject({ imported: false, remainingThreads: 3 });
  expect(await box.syncProgress()).toMatchObject({ imported: false, remainingThreads: 3 });
  expect(readings).toHaveBeenCalledTimes(1);

  // A stop is told at once: no other reading may follow for a long time.
  historyStore.defer(Date.now(), 0, 'reauth_required', true);
  historyStore.delayDispatch(0);
  vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 2000 });
  await box.runMailboxHistory();
  expect(await box.syncProgress()).toMatchObject({ paused: true, reason: 'reauth_required' });

  // Signed in again: not asked a second time.
  await ZeroDriver.prototype.retryMailboxSync.call(box);
  expect(await box.syncProgress()).toMatchObject({ paused: false });
  vi.useRealTimers();
  errors.mockRestore();
});

it('an email the Gmail allowance makes wait is no failure; one Google refuses is', async () => {
  const box = mailbox();
  const putOff = async () => {
    throw new GmailQuotaDeferredError(Date.now() + 5000, 'mailbox');
  };
  const reads: Record<string, () => Promise<unknown>> = {
    'put-off': putOff,
    // Its text was read, a picture in it was not.
    partway: () => loadGmailInlineAsset(putOff),
    refused: async () => {
      throw Object.assign(new Error('Backend error'), { code: 503 });
    },
  };
  const { historyStore } = Object.assign(box, {
    driver: {
      getMailboxHistoryId: async () => '1',
      listMailboxThreadIds: async () => ({ ids: [], nextPageToken: null }),
      get: (id: string) => reads[id]!(),
    },
  }) as unknown as { historyStore: MailHistoryStore };
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const run = async (id: string) => {
    errors.mockClear();
    historyStore.enqueue(id);
    historyStore.delayDispatch(0);
    vi.setSystemTime(Date.now() + 2000);
    await box.runMailboxHistory();
    const job = historyStore.job(Date.now() + 60_000)!;
    historyStore.acknowledgeJob(id, String(job.version));
    return [
      job.thread_id,
      job.attempts,
      errors.mock.calls.filter(([line]) => String(line).includes(id)).length,
    ];
  };
  vi.useFakeTimers({ toFake: ['Date'] });
  // Each: the email, the attempts counted, the error lines.
  expect(await run('put-off')).toEqual(['put-off', 0, 0]);
  expect(await run('partway')).toEqual(['partway', 1, 0]);
  expect(await run('refused')).toEqual(['refused', 1, 1]);
  vi.useRealTimers();
  errors.mockRestore();
});

it('tries a mailbox its provider refused again by itself, slowly, and never one that must sign in', async () => {
  const box = mailbox();
  let answer: Error | undefined = Object.assign(new Error('Forbidden'), { code: 403 });
  const asked = vi.fn(async () => {
    if (answer) throw answer;
    return '1';
  });
  const driver = {
    getMailboxHistoryId: asked,
    listMailboxThreadIds: async () => ({ ids: [], nextPageToken: null }),
  };
  // Starting again signs in anew, which gives a new driver.
  Object.assign(box, { driver, setupAuth: async () => void Object.assign(box, { driver }) });
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  /** The mailbox's own alarm, once a minute. */
  const minutes = async (count: number) => {
    for (let i = 0; i < count; i++) {
      vi.setSystemTime(Date.now() + 60_000);
      await box.runMailboxHistory();
    }
    return { asked: asked.mock.calls.length, ...(await box.syncProgress()) };
  };
  expect(await minutes(1)).toMatchObject({ asked: 1, paused: true, refusals: 1 });
  expect(await minutes(5 * 60)).toMatchObject({ asked: 1, paused: true, refusals: 1 });
  expect(await minutes(62)).toMatchObject({ asked: 2, paused: true, refusals: 2 });

  // Someone presses the button, and it is refused again: still told from a first refusal.
  await ZeroDriver.prototype.retryMailboxSync.call(box);
  expect(await box.syncProgress()).toMatchObject({ paused: false });
  expect(await minutes(1)).toMatchObject({ asked: 3, paused: true, refusals: 3 });

  answer = undefined;
  expect(await minutes(6 * 60 + 2)).toMatchObject({ paused: false, refusals: 0 });

  answer = Object.assign(new Error('Unauthorized'), { code: 401 });
  await ZeroDriver.prototype.retryMailboxSync.call(box);
  (box as unknown as { historyStore: MailHistoryStore }).historyStore.defer(
    Date.now(),
    0,
    'reauth_required',
    true,
  );
  const calls = asked.mock.calls.length;
  expect(await minutes(7 * 60)).toMatchObject({ asked: calls, paused: true, refusals: 0 });
  vi.useRealTimers();
  errors.mockRestore();
});

/** A mailbox that imports through its real queue, and what it asked its provider for. */
const importing = (read: (id: string) => Promise<unknown>) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  const started: { id: string; at: number }[] = [];
  const box = mailbox();
  Object.assign(box, {
    driver: {
      getMailboxHistoryId: async () => '1',
      listMailboxThreadIds: async () => ({ ids: [], nextPageToken: null }),
      listHistory: async () => ({ history: [], historyId: '1' }),
      get: async (id: string) => {
        started.push({ id, at: Date.now() });
        await read(id);
        const receivedOn = new Date().toISOString();
        const message = {
          id,
          tags: [],
          receivedOn,
          sender: { email: 'ann@biz.test' },
          subject: '',
        };
        return { messages: [message], latest: message };
      },
    },
  });
  const { historyStore: queue, ctx } = box as unknown as {
    historyStore: MailHistoryStore;
    ctx: { storage: { sql: { exec: never } } };
  };
  // Room for seven emails a minute.
  const quota = new GmailQuotaStore(
    { exec: ctx.storage.sql.exec, transaction: (run) => run() },
    { project: 960000, mailbox: 1200 },
  );
  quota.initialize();
  const tick = async (times: number, everyMs = 1000) => {
    for (let i = 0; i < times; i++) {
      vi.setSystemTime(Date.now() + everyMs);
      await box.runMailboxHistory();
    }
  };
  return { queue, quota, started, tick };
};

it('an old email the Gmail allowance puts off is the next one read; one that fails goes behind', async () => {
  const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
  const putOffs: { id: string; until: number; next: number }[] = [];
  const failed = new Set<string>();
  const { queue, quota, started, tick } = importing(async (id) => {
    const decision = quota.reserve('box', 120, 'backfill', Date.now());
    const putOff = async () => {
      const until = decision.allowed ? Date.now() + 1000 : decision.retryAt;
      throw new GmailQuotaDeferredError(until, 'mailbox');
    };
    if (!decision.allowed) {
      putOffs.push({ id, until: decision.retryAt, next: started.length });
      await putOff();
    }
    if (failed.has(id)) return;
    failed.add(id);
    // Its text was read, a picture in it was not.
    if (id === 'partway') await loadGmailInlineAsset(putOff);
    if (id === 'refused') throw Object.assign(new Error('Backend error'), { code: 503 });
  });
  await tick(5);
  const old = Array.from({ length: 50 }, (_, i) => `old-${i}`);
  for (const id of old) {
    queue.enqueue(id, 'backfill');
    queue.deferJob(id, String(queue.job(0)!.version), Date.now() - 1, false, false);
  }
  const untried = ['partway', 'refused', 'last'];
  for (const id of untried) queue.enqueue(id, 'backfill');
  await tick(540);
  vi.useRealTimers();
  errors.mockRestore();

  expect(putOffs.length).toBeGreaterThan(5);
  // Each is read next, once the pause is over.
  for (const { id, until, next } of putOffs) {
    expect(started[next]!.id).toBe(id);
    expect(started[next]!.at).toBeGreaterThanOrEqual(until);
  }
  // The order in which they were let through, each once but the two that failed.
  const refusedAt = new Set(putOffs.map(({ next }) => next - 1));
  expect(started.filter((_, i) => !refusedAt.has(i)).map(({ id }) => id)).toEqual([
    ...old,
    ...untried,
    'partway',
    'refused',
  ]);
});

it('while the Gmail allowance stays full, old mail asks once a pause and new mail still comes in', async () => {
  let pauseMs = 5000;
  const { queue, started, tick } = importing(async (id) => {
    if (id !== 'new') throw new GmailQuotaDeferredError(Date.now() + pauseMs, 'mailbox');
  });
  await tick(5);
  for (const id of ['old-1', 'old-2']) queue.enqueue(id, 'backfill');
  await tick(61);
  expect(started.map(({ id }) => id)).toEqual(Array(13).fill('old-1'));
  // Nothing wakes the mailbox before the pause is over.
  expect(queue.jobDue()).toBe(started.at(-1)!.at + pauseMs);

  queue.enqueue('new');
  await tick(1);
  expect(started.at(-1)!.id).toBe('new');

  // Also a pause that is too short leaves a second between two tries.
  pauseMs = 0;
  await tick(5);
  started.length = 0;
  await tick(100, 100);
  vi.useRealTimers();
  expect(started).toHaveLength(10);
});

it('new mail that arrives while an old email waits for its pictures comes in right after it', async () => {
  let enough = () => {};
  const { queue, started, tick } = importing((id) =>
    id === 'old-1' ? new Promise<void>((resolve) => (enough = resolve)) : Promise.resolve(),
  );
  await tick(5);
  for (const id of ['old-1', 'old-2']) queue.enqueue(id, 'backfill');
  const waiting = tick(1);
  await vi.waitFor(() => expect(started).toHaveLength(1));
  queue.enqueue('new');
  const next = tick(1);
  enough();
  await Promise.all([waiting, next]);
  await tick(1);
  vi.useRealTimers();
  expect(started.map(({ id }) => id)).toEqual(['old-1', 'new', 'old-2']);
});
