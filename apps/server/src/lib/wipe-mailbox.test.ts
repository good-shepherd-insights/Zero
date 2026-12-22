import { beforeEach, describe, expect, it, vi } from 'vitest';

const objects = new Set<string>();
const remove = vi.fn();
const deleteByIds = vi.fn();
const clearMailboxChatData = vi.fn();
const clearPrompts = vi.fn();
const unrouteMailbox = vi.fn();
vi.mock('./chat-attachments', () => ({ clearMailboxChatData }));
vi.mock('./prompt-store', () => ({ clearPrompts }));
vi.mock('./mail-providers', () => ({ unrouteMailbox }));
vi.mock('./memory/meaning', () => ({
  meaningConfig: { deleteBatch: 2 },
  meaningIndex: (scope: { connectionId: string }) => ({
    remove: (ids: string[]) => remove(scope.connectionId, ids),
  }),
}));
vi.mock('../env', () => ({
  env: {
    VECTORIZE: { deleteByIds },
    THREADS_BUCKET: {
      // Two a page, so a mailbox with more is emptied across pages.
      list: async ({ prefix }: { prefix: string }) => {
        const keys = [...objects].filter((key) => key.startsWith(prefix));
        const page = keys.slice(0, 2).map((key) => ({ key }));
        return { objects: page, truncated: keys.length > 2, cursor: 'next' };
      },
      delete: async (keys: string[]) => keys.forEach((key) => objects.delete(key)),
    },
  },
}));
const { wipeMailbox } = await import('./wipe-mailbox');
const { vectorId } = await import('./ai/vectors');

const mail = { prefixes: ['imap-raw/a/'], threadIds: ['t1', 't2', 't3'], messageIds: ['m1'] };

describe('wipeMailbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    objects.clear();
    for (const key of ['a/1.json', 'a/2.json', 'a/3.json', 'imap-raw/a/1.eml']) objects.add(key);
    objects.add('ab/1.json').add('imap-raw/b/1.eml');
  });

  it("removes the mailbox's stored mail and vectors, and no other mailbox's", async () => {
    expect(await wipeMailbox('a', mail)).toEqual({ objects: 4, threads: 3, messages: 1 });
    expect([...objects]).toEqual(['ab/1.json', 'imap-raw/b/1.eml']);
    expect(remove).toHaveBeenCalledWith('a', ['m1']);
    expect(deleteByIds.mock.calls.flatMap(([ids]) => ids)).toEqual(
      await Promise.all(mail.threadIds.map((id) => vectorId('a', id))),
    );
  });

  it('finishes on a second run after a failure, and a third finds nothing left', async () => {
    deleteByIds.mockRejectedValueOnce(new Error('offline'));
    await expect(wipeMailbox('a', mail)).rejects.toThrow('offline');
    expect((await wipeMailbox('a', mail)).objects).toBe(4);
    expect((await wipeMailbox('a', mail)).objects).toBe(0);
  });

  it('clears chats, prompts and the route, and fails while any of them does, so it is retried', async () => {
    const route = { providerId: 'cloudflare', email: 'a@x.test' };
    for (const step of [clearMailboxChatData, clearPrompts, unrouteMailbox]) {
      step.mockRejectedValueOnce(new Error('offline'));
      await expect(wipeMailbox('a', { ...mail, route })).rejects.toThrow('offline');
    }
    await wipeMailbox('a', { ...mail, route });
    expect(clearMailboxChatData).toHaveBeenLastCalledWith('a');
    expect(clearPrompts).toHaveBeenLastCalledWith('a');
    expect(unrouteMailbox).toHaveBeenLastCalledWith(route);
  });

  it('refuses an empty name or prefix, which would match every mailbox', async () => {
    await expect(wipeMailbox('', mail)).rejects.toThrow();
    await expect(wipeMailbox('a', { ...mail, prefixes: [''] })).rejects.toThrow();
    expect(objects.size).toBe(6);
  });
});
