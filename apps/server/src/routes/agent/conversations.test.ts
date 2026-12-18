import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { ConversationStore } from './conversations';
import fixture from './fixtures/v4-chat.json';
import { describe, expect, it } from 'vitest';
import type { UIMessage } from 'ai';

const store = () => {
  const db = new DatabaseSync(':memory:');
  type Value = string | number | boolean | null;
  function sql<T>(strings: TemplateStringsArray, ...values: Value[]): T[];
  function sql(strings: TemplateStringsArray, ...values: Value[]): unknown[] {
    const bound = values.map((v): SQLInputValue => (typeof v === 'boolean' ? Number(v) : v));
    return db.prepare(strings.join('?')).all(...bound);
  }
  return Object.assign(new ConversationStore(sql), { db });
};
const chat = (id: string, text: string): UIMessage[] => [
  { id, role: 'user', parts: [{ type: 'text', text }] },
];

describe('ConversationStore', () => {
  it('pauses the mirror from a chat switch until the tab clears the transcript', async () => {
    const conversations = store();
    const first = conversations.currentId();
    conversations.mirror(chat('a', 'first chat'));
    conversations.save('opened', chat('b', 'opened chat'));

    // Open: the server switches, then the tab never gets to clear.
    conversations.leave();
    conversations.setCurrent('opened');
    expect(conversations.mirror(chat('a', 'first chat, still on screen'))).toEqual([]);
    expect(await conversations.get('opened')).toEqual(chat('b', 'opened chat'));
    expect(await conversations.get(first)).toEqual(chat('a', 'first chat'));

    // The clear arrives: the opened chat is mirrored again.
    conversations.cleared();
    conversations.mirror([...chat('b', 'opened chat'), ...chat('c', 'follow-up')]);
    expect((await conversations.get('opened'))?.map((m) => m.id)).toEqual(['b', 'c']);
  });

  it('reopens a chat saved by ai 4 in the current message shape, leaving the record as stored', async () => {
    const conversations = store();
    const stored = JSON.stringify(fixture);
    conversations.db
      .prepare('insert into chat_conversations values (?, ?, 0, 0, ?)')
      .run('old', 'Find my latest invoice', stored);
    const messages = await conversations.get('old');
    expect(messages?.map((m) => m.parts.map((p) => p.type))).toEqual([
      ['file', 'text'],
      ['step-start', 'reasoning', 'dynamic-tool', 'step-start', 'file', 'text'],
    ]);
    expect(conversations.allMessagesJson()).toEqual([stored]);
  });

  it('titles a chat by its first user text', () => {
    const conversations = store();
    conversations.save('fresh', chat('x', 'Hello   there'));
    expect(conversations.list()[0]?.title).toBe('Hello there');
  });
});
