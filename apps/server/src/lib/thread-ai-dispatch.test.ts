import { RunCoalescer, liveRunStatus, selectAiThreads } from './thread-ai-dispatch';
import { describe, expect, it } from 'vitest';

const added = (threadId: string, labelIds: string[] = ['INBOX', 'UNREAD']) => ({
  messagesAdded: [{ message: { threadId, labelIds } }],
});

describe('selectAiThreads', () => {
  it('keeps distinct threads that received mail from someone else', () => {
    expect(
      selectAiThreads([
        added('a'),
        added('a'),
        added('sent', ['SENT']),
        added('draft', ['DRAFT']),
        added('spam', ['SPAM', 'UNREAD']),
        added('trash', ['TRASH']),
        added('promo', ['INBOX', 'CATEGORY_PROMOTIONS']),
        added('social', ['CATEGORY_SOCIAL']),
        added('updates', ['INBOX', 'CATEGORY_UPDATES']),
        { messagesAdded: [{ message: { labelIds: ['INBOX'] } }] },
        {},
        added('b'),
      ]),
    ).toEqual(['a', 'updates', 'b']);
  });

  it('runs a thread when someone else replied even if the user also sent in the same delta', () => {
    expect(selectAiThreads([added('t', ['SENT']), added('t')])).toEqual(['t']);
  });

  it('treats a delta above the limit as backfill', () => {
    const history = Array.from({ length: 4 }, (_, i) => added(`t${i}`));
    expect(selectAiThreads(history, 4)).toHaveLength(4);
    expect(selectAiThreads(history, 3)).toEqual([]);
  });
});

describe('RunCoalescer', () => {
  it('serializes runs and folds waiting duplicates into one', async () => {
    const runs = new RunCoalescer();
    const order: string[] = [];
    let release!: () => void;
    const first = runs.run('live', async () => {
      order.push('first');
      await new Promise<void>((resolve) => (release = resolve));
      return 1;
    });
    await Promise.resolve();
    const second = runs.run('live', async () => {
      order.push('second');
      return 2;
    });
    const third = runs.run('live', async () => {
      order.push('third');
      return 3;
    });
    const summary = runs.run('summary', async () => {
      order.push('summary');
      return 4;
    });
    expect(third).toBe(second);
    release();
    expect(await Promise.all([first, second, third, summary])).toEqual([1, 2, 2, 4]);
    expect(order).toEqual(['first', 'second', 'summary']);
  });

  it('keeps running after a failed task', async () => {
    const runs = new RunCoalescer();
    await expect(runs.run('a', async () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    expect(await runs.run('a', async () => 'ok')).toBe('ok');
  });
});

describe('liveRunStatus', () => {
  it('retries a run with any failed step, or a due summary that is missing', () => {
    expect(liveRunStatus(1, false, undefined)).toBe('retry');
    expect(liveRunStatus(0, true, null)).toBe('retry');
    expect(liveRunStatus(0, true, 'A summary')).toBe('done');
    expect(liveRunStatus(0, false, undefined)).toBe('done');
  });
});
