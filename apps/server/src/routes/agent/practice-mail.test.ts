import { CloudflareMailManager } from '../../lib/driver/cloudflare';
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
