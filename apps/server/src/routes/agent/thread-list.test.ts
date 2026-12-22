import { DatabaseSync } from 'node:sqlite';
import { expect, it, vi } from 'vitest';

vi.mock('cloudflare:workers', () => ({
  env: {},
  RpcTarget: class {},
  WorkerEntrypoint: class {},
  WorkflowEntrypoint: class {},
  DurableObject: class {},
}));
vi.mock('agents', () => ({ Agent: class {} }));
vi.mock('@cloudflare/ai-chat', () => ({ AIChatAgent: class {} }));
const { ZeroDriver } = await import('.');

const mailbox = (threads: Record<string, string[]>) => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE threads (id TEXT, latest_received_on TEXT, latest_label_ids TEXT)');
  Object.entries(threads).forEach(([id, labels], day) =>
    db
      .prepare('INSERT INTO threads VALUES (?, ?, ?)')
      .run(id, `2026-12-0${day + 1}T00:00:00Z`, JSON.stringify(labels)),
  );
  const exec = (sql: string, ...args: (string | number)[]) => ({
    toArray: () => db.prepare(sql).all(...args),
  });
  const box = Object.create(ZeroDriver.prototype, {
    ctx: { value: { storage: { sql: { exec } } } },
    sql: {
      value: (text: TemplateStringsArray, ...args: (string | number)[]) =>
        exec(text.join('?'), ...args).toArray(),
    },
  }) as InstanceType<typeof ZeroDriver>;
  return async (folder: string, labelIds: string[], page = {}) => {
    const { threads: found, nextPageToken } = await box.getThreadsFromDB({
      folder,
      labelIds,
      ...page,
    });
    return { ids: found.map(({ id }) => id), nextPageToken: nextPageToken ?? undefined };
  };
};

it('lists the mail of a folder that has every label asked for, newest first', async () => {
  const list = mailbox({
    a: ['SENT', 'K_x'],
    b: ['SENT'],
    c: ['SENT', 'K_x', 'K_y'],
    d: ['TRASH', 'K_x'],
    e: ['ARCHIVE', 'K_x'],
    f: ['ARCHIVE', 'SNOOZED', 'K_x'],
  });
  expect((await list('sent', ['K_x'])).ids).toEqual(['c', 'a']);
  expect((await list('sent', ['K_x', 'K_y'])).ids).toEqual(['c']);
  expect((await list('bin', ['K_x'])).ids).toEqual(['d']);
  expect((await list('archive', ['K_x'])).ids).toEqual(['e']);

  const first = await list('sent', ['K_x'], { maxResults: 1 });
  expect(first.ids).toEqual(['c']);
  const second = { maxResults: 1, pageToken: first.nextPageToken };
  expect((await list('sent', ['K_x'], second)).ids).toEqual(['a']);
});
