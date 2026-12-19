import type { LabelStorage } from '../mail-label-store';
import { describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { FactQueue } from './fact-queue';

const queue = () => {
  const db = new DatabaseSync(':memory:');
  const storage: LabelStorage = {
    exec: (query, ...args) =>
      /^\s*SELECT/i.test(query)
        ? (db.prepare(query).all(...args) as Record<string, string | number | null>[])
        : (db.prepare(query).run(...args), []),
    transaction: (fn) => fn(),
  };
  return new FactQueue(storage);
};

describe('FactQueue', () => {
  it('holds each thread once, and again only when it has newer mail', () => {
    const q = queue();
    q.mark([
      { threadId: 't1', date: 5 },
      { threadId: 't1', date: 3 },
      { threadId: 't2', date: 1 },
    ]);
    expect(q.due(10)).toEqual([
      { threadId: 't1', newest: 5 },
      { threadId: 't2', newest: 1 },
    ]);
    q.done('t1', 5);
    q.mark([{ threadId: 't1', date: 5 }]);
    expect(q.due(10)).toEqual([{ threadId: 't2', newest: 1 }]);
    q.mark([{ threadId: 't1', date: 9 }]);
    expect(q.due(1)).toEqual([{ threadId: 't1', newest: 9 }]);
    q.clear();
    expect(q.due(10)).toEqual([]);
  });
});
