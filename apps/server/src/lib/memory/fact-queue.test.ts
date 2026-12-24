import { describe, expect, it } from 'vitest';
import { sqliteQueue } from './testing';

const queue = () => sqliteQueue().queue;

describe('FactQueue', () => {
  it('holds each thread once, and again whenever it is marked', () => {
    const q = queue();
    q.mark([
      { threadId: 't1', date: 5 },
      { threadId: 't1', date: 3 },
      { threadId: 't2', date: 1 },
    ]);
    expect(q.due(10)).toEqual([
      { threadId: 't1', newest: 6, extracted: 0 },
      { threadId: 't2', newest: 1, extracted: 0 },
    ]);
    q.done('t1', 6, ['m1']);
    expect(q.due(10)).toEqual([{ threadId: 't2', newest: 1, extracted: 0 }]);
    // A late message (dated before the last draw) or one after a future-dated one queues it too.
    q.mark([{ threadId: 't1', date: 2 }]);
    expect(q.due(1)).toEqual([{ threadId: 't1', newest: 7, extracted: 6 }]);
    expect(q.readKeys('t1')).toEqual(new Set(['m1']));
    expect(q.readKeys('t2')).toBeUndefined();
    q.clear();
    expect(q.due(10)).toEqual([]);
    expect(q.readKeys('t1')).toBeUndefined();
  });
});
