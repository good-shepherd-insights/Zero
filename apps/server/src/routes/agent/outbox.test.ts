import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SendFate } from '../../lib/driver/types';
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
  /** As the Agents SDK's, which ends in deleting all of the storage. */
  async destroy() {
    (this.ctx as { storage: { deleteAll(): void } }).storage.deleteAll();
  }
}
const row = {
  mailbox: { id: 'box', userId: 'ann', name: 'Ann', accessToken: 'a', refreshToken: 'r' },
  settings: { undoSeconds: 10 },
};
const learnWritingStyle = vi.fn();
let removed = false;
vi.mock('../../lib/wipe-mailbox', () => ({ wipeMailbox: async () => ({}) }));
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
vi.mock('../../lib/sign-mail', () => ({
  signed: async (_: string, { signatureId: _chosen, ...mail }: { signatureId?: string }) => mail,
}));
vi.mock('../../services/writing-style-service', () => ({ learnWritingStyle }));
const query = { from: () => query, leftJoin: () => query, where: async () => [row] };
const run = (work: (db: unknown) => unknown) =>
  work({
    select: () => query,
    query: { connection: { findFirst: async () => (removed ? undefined : row.mailbox) } },
  });
const otherBox = { outbox: vi.fn(), createDraft: vi.fn(async () => ({ id: 'd9' })) };
const getZeroAgent = vi.fn(async (_id: string, _options: object) => otherBox);
vi.mock('../../lib/server-utils', () => ({
  getZeroAgent,
  getZeroSocketAgent: vi.fn(),
  withDb: run,
  withFreshDb: run,
}));
const { ZeroDriver } = await import('.');
const { MailSendError, NOT_SENT, TRY_AGAIN } = await import('../../lib/driver/types');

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
  const kept = new Map<string, unknown>();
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
      storage: {
        sql,
        transactionSync: (run: () => unknown) => run(),
        get: async (key: string) => kept.get(key),
        put: async (key: string, value: unknown) => kept.set(key, value),
        delete: async (key: string) => kept.delete(key),
        deleteAll: () => {
          for (const { type, name } of db
            .prepare(
              "SELECT type, name FROM sqlite_master WHERE type IN ('trigger', 'table') AND name NOT LIKE 'sqlite_%' ORDER BY type DESC",
            )
            .all())
            db.exec(`DROP ${type} IF EXISTS "${name}"`);
          kept.clear();
        },
      },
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
    getDraft: async (id: string) => ({ id }),
    listDrafts: async () => ({ threads: [{ id: 'd1' }, { id: 'd2' }] }),
  };
  Object.assign(box, { driver });
  return { box, driver, files, background, db };
};

beforeEach(() => vi.useFakeTimers({ now: Date.UTC(2026, 11, 22, 12) }));
afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
  removed = false;
  row.mailbox.userId = 'ann';
});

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
  const held = await box.outbox('hold', { mail: { ...mail, signatureId: null }, draftId: 'd1' });
  if ('refused' in held) throw new Error(held.refused);
  expect(await box.outbox('cancel', held.id)).toEqual({ stopped: true, draftId: 'd1' });
  await vi.advanceTimersByTimeAsync(60_000);
  await Promise.all(background);
  expect(driver.createDraft).toHaveBeenCalledOnce();
  expect(driver.sendDraft).not.toHaveBeenCalled();
  expect(await box.getDraft('d1')).toMatchObject({ signatureId: null });
  await box.deleteDraft('d1');
  expect(await box.getDraft('d1')).toMatchObject({ signatureId: undefined });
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

it('sends a draft once when Send is pressed twice at once, and not one that is gone', async () => {
  const { box, driver } = mailbox();
  const answers = await Promise.all([box.sendDraft('d1', mail), box.sendDraft('d1', mail)]);
  expect(answers).toEqual([{ threadId: 't1' }, { refused: 'emailWaiting' }]);
  Object.assign(driver, { hasDraft: () => false });
  expect(await box.sendDraft('d3', mail)).toEqual({ refused: 'draftGone' });
  // A copy of a server's mail can be behind: not seeing the draft proves nothing.
  Object.assign(driver, { hasDraft: () => null });
  expect(await box.sendDraft('d2', mail)).toEqual({ threadId: 't1' });
  expect(driver.sendDraft).toHaveBeenCalledTimes(2);
});

it('lets only the send that claimed a draft delete it', async () => {
  const { box, driver } = mailbox();
  await box.outbox('claimDraft', 'd1', 'send-1');
  expect(await box.sendDraft('d1', mail)).toEqual({ refused: 'emailWaiting' });
  expect(await box.deleteDraft('d1')).toEqual({ refused: 'emailWaiting' });
  expect(await box.deleteDraft('d1', 'send-2')).toEqual({ refused: 'emailWaiting' });
  expect((await box.listDrafts({})).threads.map(({ id }) => id)).toEqual(['d2']);
  await box.deleteDraft('d1', 'send-1');
  expect(driver.deleteDraft).toHaveBeenCalledExactlyOnceWith('d1');
  expect(await box.createDraft({ id: 'd1' } as never)).toEqual({ refused: 'draftGone' });
  expect(driver.sendDraft).not.toHaveBeenCalled();
});

it('answers that a draft is gone when it is opened, where the mailbox knows', async () => {
  const { box, driver } = mailbox();
  Object.assign(driver, { hasDraft: () => false });
  expect(await box.getDraft('d1')).toEqual({ refused: 'draftGone' });
  Object.assign(driver, { hasDraft: () => null });
  expect(await box.getDraft('d1')).toMatchObject({ id: 'd1' });
});

it('answers that a draft is gone when it went while it was being saved', async () => {
  const { box, driver } = mailbox();
  driver.createDraft.mockRejectedValueOnce(
    new MailSendError('x', 'E_X', { is: 'notSent', reason: 'draftGone' }),
  );
  expect(await box.createDraft({ id: 'd1' } as never)).toEqual({ refused: 'draftGone' });
  expect(driver.createDraft).toHaveBeenCalledTimes(1);
  driver.createDraft.mockRejectedValueOnce(new Error('storage is down'));
  await expect(box.createDraft({ id: 'd1' } as never)).rejects.toThrow('storage is down');
});

const refused = (fate: SendFate, reason?: 'signingFailed' | 'sendingPaused') =>
  new MailSendError('Said no', 'E_X', fate, [], { reason });

it('answers why a send reached nobody, and throws an unclear one', async () => {
  const { box } = mailbox();
  const create = vi.fn(async (): Promise<unknown> => ({ id: 'm1' }));
  Object.assign(box, { driver: { create } });
  expect(await box.create(mail)).toEqual({ id: 'm1' });
  // Drivers may wrap it.
  for (const [error, answer] of [
    [refused({ is: 'notSent', reason: 'dayLimit' }), { notSent: 'dayLimit' }],
    [refused({ is: 'notSent', reason: 'monthLimit' }), { notSent: 'monthLimit' }],
    [refused({ is: 'notSent', reason: 'draftGone' }), { notSent: 'draftGone' }],
    [refused({ is: 'notSent', reason: 'reconnect' }), { notSent: 'connectionExpired' }],
    // Its own words, 'Said no', are for the log.
    [refused(NOT_SENT), { notSent: 'providerRefused' }],
    [refused(NOT_SENT, 'signingFailed'), { notSent: 'signingFailed' }],
    [refused(NOT_SENT, 'sendingPaused'), { notSent: 'sendingPaused' }],
    [refused(TRY_AGAIN), { notSent: 'rateLimited' }],
  ] as const)
    for (const thrown of [error, Object.assign(new Error('x'), { originalError: error })]) {
      create.mockRejectedValueOnce(thrown);
      expect(await box.create(mail)).toEqual(answer);
    }
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  create.mockRejectedValueOnce(new MailSendError('550 no bo@x.test here', 'E_X', NOT_SENT));
  expect(await box.create(mail)).toEqual({ notSent: 'providerRefused' });
  expect(warn.mock.calls.at(-1)?.[1]).toMatchObject({ message: '550 no [email] here' });
  warn.mockRestore();
  const offline = new Error('offline');
  create.mockRejectedValueOnce(offline);
  await expect(box.create(mail)).rejects.toBe(offline);
});

describe('an email sent without waiting that reached only some', () => {
  const email = { ...mail, to: [{ email: 'Bo@x.test' }, { email: 'cy@x.test' }] };
  const partly = (rest: 'notSent' | 'maybeSent') =>
    refused({ is: 'partly', reached: ['Bo@x.test'], rest });
  const reached = ['bo@x.test'];

  it('is left as a draft for the others, over its own if it has one', async () => {
    const { box, driver } = mailbox();
    const create = vi.fn().mockRejectedValueOnce(partly('notSent'));
    Object.assign(driver, { create });
    expect(await box.create(email)).toEqual({ partly: 'partly', reached, draftId: 'new' });
    driver.sendDraft.mockRejectedValueOnce(partly('notSent'));
    expect(await box.sendDraft('d1', email)).toEqual({ partly: 'partly', reached, draftId: 'd1' });
    expect(driver.createDraft.mock.calls).toEqual([
      [expect.objectContaining({ id: null, to: 'cy@x.test' })],
      [expect.objectContaining({ id: 'd1', to: 'cy@x.test' })],
    ]);
    // It can be sent again: that draft was not taken for one that went.
    expect(await box.sendDraft('d1', email)).toEqual({ threadId: 't1' });
  });

  it('says so when the others may have it', async () => {
    const { box, driver } = mailbox();
    Object.assign(driver, { create: vi.fn().mockRejectedValueOnce(partly('maybeSent')) });
    expect(await box.create(email)).toEqual({ partly: 'partlyUnclear', reached, draftId: 'new' });
  });

  it('still says who has it when no draft can be saved', async () => {
    const { box, driver } = mailbox();
    driver.createDraft.mockRejectedValue(new Error('offline'));
    driver.sendDraft.mockRejectedValueOnce(partly('notSent'));
    expect(await box.sendDraft('d1', email)).toEqual({
      partly: 'partlyUnclear',
      reached,
      draftId: null,
    });
  });

  it('goes back to the mailbox it was written in', async () => {
    const { box, driver } = mailbox();
    Object.assign(driver, { create: vi.fn().mockRejectedValueOnce(partly('notSent')) });
    expect(await box.create(email, 'home')).toEqual({ partly: 'partly', reached, draftId: 'd9' });
    expect(getZeroAgent).toHaveBeenLastCalledWith('home');
    expect(otherBox.createDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: null, to: 'cy@x.test' }),
    );
    expect(driver.createDraft).not.toHaveBeenCalled();
  });
});

it('keeps or frees the draft in the other mailbox, without signing in there', async () => {
  const { box, background } = mailbox();
  Object.assign(box, { driver: { create: async () => ({ threadId: 't1' }) } });
  otherBox.outbox.mockResolvedValue(true);
  const source = { mailboxId: 'home', draftId: 'r:1', send: 'send-1' };
  await box.outbox('hold', { mail, source });
  await vi.advanceTimersByTimeAsync(10_000);
  await Promise.all(background);
  expect(otherBox.outbox).toHaveBeenCalledExactlyOnceWith('keepClaim', 'r:1', 'send-1');
  const { box: second } = mailbox();
  const held = await second.outbox('hold', { mail, source });
  if ('refused' in held) throw new Error(held.refused);
  await second.outbox('cancel', held.id);
  expect(otherBox.outbox).toHaveBeenLastCalledWith('releaseDraft', 'r:1', 'send-1');
  for (const call of getZeroAgent.mock.calls)
    expect(call).toEqual(['home', { initializeAuth: false }]);
});

it('writes an undone email back into the mailbox it came from', async () => {
  const { box } = mailbox();
  otherBox.outbox.mockResolvedValue(true);
  const held = await box.outbox('hold', {
    mail,
    source: { mailboxId: 'home', draftId: 'r:1', send: 'send-1' },
  });
  if ('refused' in held) throw new Error(held.refused);
  expect(await box.outbox('cancel', held.id, 'home')).toEqual({
    stopped: true,
    draftId: 'd9',
    draftMailbox: 'home',
  });
  expect(otherBox.createDraft).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ id: null, to: 'bo@x.test', threadId: null }),
  );
});

describe('the hours, pace and send records of a marketing mailbox', () => {
  const marketing = async () => {
    const all = mailbox();
    Object.assign(all.box, { providerId: 'google', mailType: 'outreach' });
    await all.box.outreach(
      'saveRule',
      {
        kind: 'limit',
        scope: 'from_address',
        amount: 20,
        perSeconds: 3600,
      },
      true,
    );
    all.db.exec("INSERT INTO mail_sent_copy VALUES ('1', 1, 'bo@x.test', 'x.test')");
    return all;
  };
  const kept = (db: DatabaseSync) =>
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE name IN ('mail_sending_rule', 'mail_sent_copy')",
      )
      .all();

  it('go with the mailbox once it is removed, not when its removal failed', async () => {
    const { box, db } = await marketing();
    await box.wipeRemoved({ prefixes: [] });
    expect(kept(db)).toHaveLength(2);
    removed = true;
    await box.wipeRemoved({ prefixes: [] });
    expect(kept(db)).toEqual([]);
  });

  it('stay when the mailbox passes to someone else, whose mail it now paces', async () => {
    const { box, db } = await marketing();
    const held = await box.outbox('hold', { mail });
    if ('refused' in held) throw new Error(held.refused);
    db.exec('UPDATE mail_outbox SET held_by = \'{"kind":"day"}\', waits_from = due_at');
    expect(await box.outreach('held')).toMatchObject({ done: [{ id: held.id }] });
    row.mailbox.userId = 'cy';
    // What its old holder left waiting never goes by itself.
    expect(await box.outreach('held')).toEqual({ done: [] });
    expect(await box.outreach('rules')).toMatchObject({ done: [{ kind: 'limit', amount: 20 }] });
    expect(db.prepare('SELECT address FROM mail_sent_copy').all()).toHaveLength(1);
  });
});
