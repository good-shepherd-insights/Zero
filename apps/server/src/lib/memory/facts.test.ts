import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactQueue } from './fact-queue';

const aiText = vi.fn();
const remember = vi.fn(async () => {});
const mode = { memoryFacts: 'button', disabled: false };
const scope = { orgId: null, connectionId: 'box-a', userId: 'u' };
vi.mock('../ai-models', () => ({ aiText }));
vi.mock('../ai-access', () => ({
  getMailboxAi: async () => ({ work: { scope, perMinute: 1 }, settings: mode }),
  limitAi: async () => {},
}));
const held: { key: string; fact: string; threadId: string | null }[] = [];
vi.mock('../ai/context', () => ({
  contextConfig: { memory: { keyMaxChars: 80 } },
  mailboxMemoryStore: () => ({ remember, list: async () => held }),
}));
vi.mock('../server-utils', () => ({ withDb: (run: (db: unknown) => unknown) => run('db') }));
const { drainFacts, extractFacts, factsConfig, rememberThreadNow } = await import('./facts');

beforeEach(() => {
  aiText.mockReset();
  remember.mockClear();
});

describe('extractFacts', () => {
  it('keeps well-formed facts up to the cap, and treats bad output as none', async () => {
    const many = Array.from({ length: factsConfig.perThread + 2 }, (_, i) => ({
      key: `k${i}`,
      fact: 'f',
    }));
    aiText.mockResolvedValueOnce(`Sure:\n${JSON.stringify(many)}`);
    expect(await extractFacts(scope, '<thread/>')).toHaveLength(factsConfig.perThread);
    aiText.mockResolvedValueOnce('[{"key": 1}]');
    expect(await extractFacts(scope, '<thread/>')).toEqual([]);
    aiText.mockResolvedValueOnce('[not json]');
    expect(await extractFacts(scope, '<thread/>')).toEqual([]);
    aiText.mockResolvedValueOnce(null);
    expect(await extractFacts(scope, '<thread/>')).toEqual([]);
    expect(aiText).toHaveBeenLastCalledWith('memoryFacts', scope, expect.any(String), '<thread/>');
  });
});

describe('drainFacts', () => {
  const queue = () => ({ due: () => [{ threadId: 't1', newest: 5 }], done: vi.fn() });

  it.each(['button', 'proactive'])('draws and saves facts in %s mode', async (m) => {
    mode.memoryFacts = m;
    aiText.mockResolvedValueOnce('[{"key":"k","fact":"Ann pays on the 1st"}]');
    const q = queue();
    await drainFacts('box-a', q as unknown as FactQueue, async () => '<thread/>');
    expect(remember).toHaveBeenCalledWith({
      key: 'k',
      fact: 'Ann pays on the 1st',
      source: 'agent',
      threadId: 't1',
    });
    expect(q.done).toHaveBeenCalledWith('t1', 5);
  });

  it('makes no model call when facts are off, even for queued threads', async () => {
    mode.memoryFacts = 'off';
    const q = queue();
    await drainFacts('box-a', q as unknown as FactQueue, async () => '<thread/>');
    expect(aiText).not.toHaveBeenCalled();
    expect(q.done).not.toHaveBeenCalled();
  });
});

describe('rememberThreadNow', () => {
  const queue = () => ({ mark: vi.fn(), done: vi.fn() });
  const thread = { threadId: 't2', date: 9 };

  it('returns the facts kept, skips one memory refuses, and marks the thread done', async () => {
    mode.memoryFacts = 'button';
    aiText.mockResolvedValueOnce('[{"key":"a","fact":"A"},{"key":"b","fact":"B"}]');
    remember.mockImplementationOnce(async () => {
      const { ReasonError } = await import('../error-reasons');
      throw new ReasonError('memoryFull', { params: { max: 1 } });
    });
    const q = queue();
    expect(
      await rememberThreadNow('box-a', q as unknown as FactQueue, thread, async () => '<t/>'),
    ).toEqual([{ key: 'b', fact: 'B' }]);
    expect(q.done).toHaveBeenCalledWith('t2', 9);
  });

  it('returns the text a fact replaced, so an undo can restore it', async () => {
    mode.memoryFacts = 'button';
    held.push({ key: 'a', fact: 'old', threadId: 't0' });
    aiText.mockResolvedValueOnce('[{"key":"a","fact":"new"}]');
    expect(
      await rememberThreadNow('box-a', queue() as unknown as FactQueue, thread, async () => '<t/>'),
    ).toEqual([{ key: 'a', fact: 'new', previous: { fact: 'old', threadId: 't0' } }]);
    held.length = 0;
  });

  it('remembering a thread twice adds no copy: the model sees its facts, a restated one is dropped', async () => {
    mode.memoryFacts = 'button';
    held.push({ key: 'lift', fact: 'The elevator is booked for Saturday.', threadId: 't2' });
    aiText.mockResolvedValueOnce(
      '[{"key":"elevator-date","fact":"the elevator is booked for saturday."},{"key":"lift","fact":"The elevator is booked for Sunday."}]',
    );
    expect(
      await rememberThreadNow('box-a', queue() as unknown as FactQueue, thread, async () => '<t/>'),
    ).toEqual([
      {
        key: 'lift',
        fact: 'The elevator is booked for Sunday.',
        previous: { fact: 'The elevator is booked for Saturday.', threadId: 't2' },
      },
    ]);
    expect(aiText.mock.lastCall?.[3]).toContain('lift: The elevator is booked for Saturday.');
    held.length = 0;
  });

  it('keeps two facts the model put under one key, each under its own, and a second Remember adds none', async () => {
    mode.memoryFacts = 'button';
    const reply =
      '[{"key":"contact-qaperson","fact":"QA Person phone 410-555-0100."},{"key":"contact-qaperson","fact":"QA Organization address: 1 Example Street."},{"key":"contact-qaperson","fact":"qa person  phone\\n410-555-0100."}]';
    // contact-qaperson-2 is held from another thread, so the free key is -3.
    held.push({ key: 'contact-qaperson-2', fact: 'Other.', threadId: 't9' });
    aiText.mockResolvedValueOnce(reply);
    const kept = await rememberThreadNow(
      'box-a',
      queue() as unknown as FactQueue,
      thread,
      async () => '<t/>',
    );
    const phone = { key: 'contact-qaperson', fact: 'QA Person phone 410-555-0100.' };
    const address = {
      key: 'contact-qaperson-3',
      fact: 'QA Organization address: 1 Example Street.',
    };
    // What Remember returns, and Undo forgets, is exactly what was stored.
    expect(kept).toEqual([phone, address]);
    expect(remember).toHaveBeenCalledTimes(2);
    expect(remember).toHaveBeenNthCalledWith(1, expect.objectContaining(phone));
    expect(remember).toHaveBeenNthCalledWith(2, expect.objectContaining(address));

    held.push({ ...phone, threadId: 't2' }, { ...address, threadId: 't2' });
    remember.mockClear();
    aiText.mockResolvedValueOnce(reply);
    expect(
      await rememberThreadNow('box-a', queue() as unknown as FactQueue, thread, async () => '<t/>'),
    ).toEqual([]);
    expect(remember).not.toHaveBeenCalled();
    held.length = 0;
  });

  it('shares one model call with a drain already drawing the same thread', async () => {
    mode.memoryFacts = 'button';
    aiText.mockResolvedValue('[{"key":"k","fact":"F"}]');
    const drain = drainFacts(
      'box-a',
      { due: () => [{ threadId: 't2', newest: 9 }], done: vi.fn() } as unknown as FactQueue,
      async () => '<t/>',
    );
    const now = rememberThreadNow(
      'box-a',
      queue() as unknown as FactQueue,
      thread,
      async () => '<t/>',
    );
    await Promise.all([drain, now]);
    expect(aiText).toHaveBeenCalledTimes(1);
    aiText.mockReset();
  });

  it('refuses with facts off, without a model call', async () => {
    mode.memoryFacts = 'off';
    const q = queue();
    await expect(
      rememberThreadNow('box-a', q as unknown as FactQueue, thread, async () => '<t/>'),
    ).rejects.toThrow();
    expect(aiText).not.toHaveBeenCalled();
    expect(q.done).not.toHaveBeenCalled();
  });
});
