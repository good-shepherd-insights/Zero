import { beforeEach, describe, expect, it, vi } from 'vitest';

let holder: string | undefined;
const clearPrompts = vi.fn();
vi.mock('./prompt-store', () => ({ clearPrompts }));
vi.mock('./server-utils', () => ({
  withFreshDb: (run: (db: unknown) => unknown) =>
    run({ query: { connection: { findFirst: async () => holder && { userId: holder } } } }),
}));
const { holdChat, isHeld, settleHold } = await import('./chat-hold');

const kept = new Map<string, unknown>();
const storage = {
  get: async (key: string) => kept.get(key),
  put: async (key: string, value: unknown) => void kept.set(key, value),
  delete: async (key: string) => kept.delete(key),
} as never;
const clear = vi.fn(async () => kept.clear());
const settle = (id: string) => settleHold(storage, 'box', { id, userId: 'bo' }, clear);

describe('a chat held while its mailbox moves', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    kept.clear();
    await holdChat(storage, { id: 'move-1', userId: 'bo' });
  });

  it("clears the old holder's chats and prompts once someone else has the mailbox", async () => {
    holder = 'ann';
    expect(await isHeld(storage)).toBe(true);
    await settle('move-1');
    expect(clearPrompts).toHaveBeenCalledWith('box');
    expect(clear).toHaveBeenCalledOnce();
    expect(await isHeld(storage)).toBe(false);
  });

  it('opens the chat again, nothing cleared, when the move failed', async () => {
    holder = 'bo';
    await settle('move-1');
    expect(clear).not.toHaveBeenCalled();
    expect(clearPrompts).not.toHaveBeenCalled();
    expect(await isHeld(storage)).toBe(false);
  });

  it("leaves a later move's hold alone", async () => {
    holder = 'ann';
    await holdChat(storage, { id: 'move-2', userId: 'ann' });
    await settle('move-1');
    expect(await isHeld(storage)).toBe(true);
    expect(clear).not.toHaveBeenCalled();
  });

  it('still clears after a move so slow that its hold was given up as abandoned', async () => {
    holder = 'bo';
    await settle('move-1');
    holder = 'ann';
    await settle('move-1');
    expect(clear).toHaveBeenCalledOnce();
  });
});
