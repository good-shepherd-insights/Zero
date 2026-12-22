import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';

/** The parts of the Agents SDK the mailbox's outbox runs on. */
class FakeAgent {
  schedules: { id: string; callback: string; time: number }[] = [];
  constructor(
    public ctx: unknown,
    public env: unknown,
  ) {}
  get name() {
    return 'box';
  }
  getSchedules() {
    return this.schedules;
  }
  async schedule(when: Date, callback: string) {
    this.schedules.push({ id: String(this.schedules.length), callback, time: +when / 1000 });
  }
  async cancelSchedule(id: string) {
    this.schedules = this.schedules.filter((schedule) => schedule.id !== id);
  }
}
const row = {
  mailbox: { id: 'box', userId: 'ann', name: 'Ann', accessToken: 'a', refreshToken: 'r' },
  settings: { undoSeconds: 10 },
};
const learnWritingStyle = vi.fn();
vi.mock('cloudflare:workers', () => ({ RpcTarget: class {}, env: {} }));
vi.mock('agents', () => ({ Agent: FakeAgent }));
vi.mock('@cloudflare/ai-chat', () => ({ AIChatAgent: FakeAgent }));
vi.mock('dormroom', () => ({
  Migratable: () => (target: unknown) => target,
  Queryable: () => (target: unknown) => target,
  Transfer: class {},
}));
vi.mock('./rpc', () => ({ DriverRpcDO: class {} }));
vi.mock('./tools', () => ({ tools: vi.fn(), otherMailboxTools: vi.fn() }));
vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../services/writing-style-service', () => ({ learnWritingStyle }));
const query = { from: () => query, leftJoin: () => query, where: async () => [row] };
const run = (work: (db: unknown) => unknown) =>
  work({ select: () => query, query: { connection: { findFirst: async () => row.mailbox } } });
vi.mock('../../lib/server-utils', () => ({
  getZeroSocketAgent: vi.fn(),
  withDb: run,
  withFreshDb: run,
}));
const { ZeroDriver } = await import('.');

const mail = {
  to: [{ email: 'bo@x.test' }],
  subject: 'Hi',
  message: '<p>x</p>',
  attachments: [],
  headers: {},
};

const mailbox = () => {
  const db = new DatabaseSync(':memory:');
  const files = new Map<string, string>();
  const background: Promise<unknown>[] = [];
  const sql = {
    exec: (query: string, ...args: (string | number | null)[]) => {
      const statement = db.prepare(query);
      const rows = /^\s*(SELECT|PRAGMA)/i.test(query)
        ? statement.all(...args)
        : (statement.run(...args), []);
      return Object.assign(rows, { toArray: () => rows });
    },
  };
  const box = new ZeroDriver(
    {
      storage: { sql, transactionSync: (run: () => unknown) => run() },
      waitUntil: (work: Promise<unknown>) => background.push(work),
    } as never,
    {
      THREADS_BUCKET: {
        put: async (key: string, value: string) => files.set(key, value),
        get: async (key: string) => files.has(key) && { text: async () => files.get(key) },
        delete: async (key: string) => files.delete(key),
        list: async () => ({ objects: [] }),
      },
    } as never,
  );
  const driver = {
    sendDraft: vi.fn(async () => ({ threadId: 't1' })),
    createDraft: vi.fn(async (draft: { id: string | null }) => ({ id: draft.id ?? 'new' })),
    deleteDraft: vi.fn(async () => {}),
    listDrafts: async () => ({ threads: [{ id: 'd1' }, { id: 'd2' }] }),
  };
  Object.assign(box, { driver });
  return { box, driver, files, background };
};

beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12) }));
afterEach(() => vi.useRealTimers());

it('holds an email for the undo time the person chose, then sends it from its draft', async () => {
  const { box, driver, files, background } = mailbox();
  const held = await box.outbox('hold', { mail, draftId: 'd1' });
  if ('refused' in held) throw new Error(held.refused);
  expect([...files.keys()]).toEqual([`box/outbox/${held.id}.json`]);
  // The timer for an open mailbox, and the alarm for one that is unloaded.
  expect(+new Date(held.dueAt)).toBe(Date.now() + 10_000);
  expect(box.getSchedules()).toMatchObject([
    { callback: 'runOutbox', time: (Date.now() + 10_000) / 1000 },
  ]);

  // Until then nothing else may send, change or show the draft.
  expect(await box.sendDraft('d1', mail)).toEqual({ refused: 'emailWaiting' });
  expect(await box.createDraft({ id: 'd1' } as never)).toEqual({ refused: 'emailWaiting' });
  expect(await box.deleteDraft('d1')).toEqual({ refused: 'emailWaiting' });
  expect((await box.listDrafts({})).threads.map(({ id }) => id)).toEqual(['d2']);

  await vi.advanceTimersByTimeAsync(9_000);
  expect(driver.sendDraft).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1_000);
  await Promise.all(background);
  expect(driver.sendDraft).toHaveBeenCalledExactlyOnceWith('d1', mail);
  expect(await box.outbox('status', held.id)).toMatchObject({ state: 'sent', threadId: 't1' });
  expect(learnWritingStyle).toHaveBeenCalledExactlyOnceWith(row.mailbox, mail.message);
  expect(files.size).toBe(0);
});

it('puts an undone email back in its draft and never sends it', async () => {
  const { box, driver, background } = mailbox();
  const held = await box.outbox('hold', { mail, draftId: 'd1' });
  if ('refused' in held) throw new Error(held.refused);
  expect(await box.outbox('cancel', held.id)).toEqual({ stopped: true, draftId: 'd1' });
  await vi.advanceTimersByTimeAsync(60_000);
  await Promise.all(background);
  expect(driver.createDraft).toHaveBeenCalledOnce();
  expect(driver.sendDraft).not.toHaveBeenCalled();
  await box.deleteDraft('d1');
  expect(driver.deleteDraft).toHaveBeenCalledWith('d1');
});

it('ends on the newest sender name when two renames cross', async () => {
  const { box, driver } = mailbox();
  const setSenderName = vi.fn();
  Object.assign(driver, { setSenderName });
  const first = box.readSenderName();
  row.mailbox.name = 'Ann Lee';
  await Promise.all([first, box.readSenderName()]);
  expect(setSenderName).toHaveBeenCalledTimes(2);
  expect(setSenderName).toHaveBeenLastCalledWith('Ann Lee');
});
