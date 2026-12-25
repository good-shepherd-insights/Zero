import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FactQueue } from './fact-queue';
import { sqliteQueue } from './testing';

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

  it('keeps the well-formed facts of a reply that has one malformed', async () => {
    aiText.mockResolvedValueOnce(
      '[{"pier-7-badge":"Drivers need a badge."},{"key":"k","fact":"F"}]',
    );
    expect(await extractFacts(scope, '<thread/>')).toEqual([{ key: 'k', fact: 'F' }]);
  });
});

/**
 * A thread's mail as the hosted driver gives it: stored dates of all but drafts, and every
 * message whose bytes are held, drafts too.
 */
const mailOf = (
  dates: Record<string, number>,
  drafts: string[] = [],
  bodies: Record<string, string> = {},
) => {
  type Message = { id: string; decodedBody?: string; isDraft?: boolean };
  const get = vi.fn(
    async (): Promise<{ messages: Message[] }> => ({
      messages: [
        ...Object.keys(dates).map((id) => ({ id, decodedBody: bodies[id] })),
        ...drafts.map((id) => ({ id, isDraft: true })),
      ],
    }),
  );
  return { get, messageDates: () => new Map(Object.entries(dates)) };
};
// Like threadToXML: headers, then the body.
const toText = async (messages: { id: string; decodedBody?: string }[]) =>
  messages
    .map((m) => (m.decodedBody ? `<date>${m.id} date</date>${m.decodedBody}` : `<${m.id}/>`))
    .join('');
type Mail = Parameters<typeof drainFacts>[2];
type ToText = Parameters<typeof drainFacts>[3];
const drain = (queue: FactQueue, mail: ReturnType<typeof mailOf>) =>
  drainFacts('box-a', queue, mail as unknown as Mail, toText as unknown as ToText);
const modelInput = () => aiText.mock.lastCall?.[3];

describe('drainFacts', () => {
  beforeEach(() => {
    mode.memoryFacts = 'proactive';
    aiText.mockResolvedValue('[]');
  });

  it.each(['button', 'proactive'])('draws and saves facts in %s mode', async (m) => {
    mode.memoryFacts = m;
    aiText.mockResolvedValueOnce('[{"key":"k","fact":"Ann pays on the 1st"}]');
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 5 }]);
    await drain(queue, mailOf({ m1: 5 }));
    expect(remember).toHaveBeenCalledWith({
      key: 'k',
      fact: 'Ann pays on the 1st',
      threadId: 't1',
      source: 'agent',
    });
    expect(queue.due(10)).toEqual([]);
  });

  it('a second reply is read alone, never with the message read before it', async () => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10 }));
    expect(modelInput()).toBe('<m1/>');
    queue.mark([{ threadId: 't1', date: 20 }]);
    await drain(queue, mailOf({ m1: 10, m2: 20 }));
    expect(modelInput()).toBe('<m2/>');
  });

  it('reads a late reply dated before the last one read', async () => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10 }));
    // The thread's newest date is still m1's, as threadBriefs gives it.
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10, late: 5 }));
    expect(modelInput()).toBe('<late/>');
  });

  it('reads a normal reply after a future-dated message', async () => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 9e12 }]);
    await drain(queue, mailOf({ future: 9e12 }));
    queue.mark([{ threadId: 't1', date: 9e12 }]);
    await drain(queue, mailOf({ future: 9e12, reply: 20 }));
    expect(modelInput()).toBe('<reply/>');
  });

  it('reads a message with the same date as the one read before it', async () => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10 }));
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10, m2: 10 }));
    expect(modelInput()).toBe('<m2/>');
  });

  it('never reads a draft: a message and a draft give only the message, then the sent copy once', async () => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10 }, ['d1']));
    expect(modelInput()).toBe('<m1/>');
    expect(queue.readKeys('t1')).toEqual(new Set(['m1']));
    // The draft alone fetches no mail.
    queue.mark([{ threadId: 't1', date: 10 }]);
    const drafting = mailOf({ m1: 10 }, ['d1']);
    await drain(queue, drafting);
    expect(drafting.get).not.toHaveBeenCalled();
    queue.mark([{ threadId: 't1', date: 20 }]);
    await drain(queue, mailOf({ m1: 10, sent: 20 }));
    expect(modelInput()).toBe('<sent/>');
    expect(aiText).toHaveBeenCalledTimes(2);
  });

  it('reads two messages that came in one batch together', async () => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10 }));
    queue.mark([{ threadId: 't1', date: 30 }]);
    await drain(queue, mailOf({ m1: 10, m2: 20, m3: 30 }));
    expect(modelInput()).toBe('<m2/><m3/>');
  });

  it('a thread drawn before this change is not drawn again: what it held then counts as read', async () => {
    const { queue, storage } = sqliteQueue();
    // As the previous version left it: drawn up to m2's date, no messages kept.
    queue.mark([{ threadId: 't1', date: 10 }]);
    storage.exec('UPDATE mail_memory_threads SET extracted = 10');
    queue.mark([{ threadId: 't1', date: 10 }]);
    const before = mailOf({ m1: 5, m2: 10 });
    await drain(queue, before);
    expect(aiText).not.toHaveBeenCalled();
    expect(before.get).not.toHaveBeenCalled();
    expect(queue.due(10)).toEqual([]);
    queue.mark([{ threadId: 't1', date: 12 }]);
    await drain(queue, mailOf({ m1: 5, m2: 10, m3: 12 }));
    expect(modelInput()).toBe('<m3/>');
    queue.mark([{ threadId: 't1', date: 14 }]);
    await drain(queue, mailOf({ m1: 5, m2: 10, m3: 12, m4: 14 }));
    expect(modelInput()).toBe('<m4/>');
  });

  it('a thread drawn before this change and cleared with no model call reads only its next reply', async () => {
    const { queue, storage } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    storage.exec('UPDATE mail_memory_threads SET extracted = 10');
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 5, m2: 10 }));
    expect(queue.readKeys('t1')).toEqual(new Set(['m1', 'm2']));
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 5, m2: 10, late: 3 }));
    expect(modelInput()).toBe('<late/>');
    expect(aiText).toHaveBeenCalledTimes(1);
  });

  it('marks as read only what was read: a message whose bytes were missing is read next time', async () => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 20 }]);
    const partial = mailOf({ m1: 10, m2: 20 });
    partial.get.mockResolvedValueOnce({ messages: [{ id: 'm1' }] });
    await drain(queue, partial);
    expect(modelInput()).toBe('<m1/>');
    // Done for now, so not retried on every run; the next mark reads what was left.
    expect(queue.due(10)).toEqual([]);
    queue.mark([{ threadId: 't1', date: 20 }]);
    await drain(queue, mailOf({ m1: 10, m2: 20 }));
    expect(modelInput()).toBe('<m2/>');
  });

  it('leaves the thread due, with nothing marked read, when the model call fails', async () => {
    aiText.mockReset().mockRejectedValueOnce(new Error('model down'));
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 9 }]);
    await expect(drain(queue, mailOf({ m1: 9 }))).rejects.toThrow('model down');
    expect(queue.due(10)).toHaveLength(1);
    expect(queue.readKeys('t1')).toBeUndefined();
  });

  it('makes no model call when facts are off, even for queued threads', async () => {
    mode.memoryFacts = 'off';
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 9 }]);
    await drain(queue, mailOf({ m1: 9 }));
    expect(aiText).not.toHaveBeenCalled();
    expect(queue.due(10)).toHaveLength(1);
  });
});

describe('changing a fact noted from the thread', () => {
  const m1 = 'The dock opens at 6:30 AM. QA Org line, 1 Example Street';
  // Drawn before from m1, with this fact noted; m2 arrives.
  const drawn = (m2: string) => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    queue.done('t1', 10, ['m1']);
    queue.mark([{ threadId: 't1', date: 20 }]);
    held.push({ key: 'dock-hours', fact: 'The QA Org dock opens at 6:30 AM.', threadId: 't1' });
    return { queue, mail: mailOf({ m1: 10, m2: 20 }, [], { m1, m2 }) };
  };
  const answer = (f: object) => aiText.mockResolvedValueOnce(JSON.stringify([f]));
  const changed = () =>
    remember.mock.calls.map((call) => (call as unknown as [{ fact: string }])[0].fact);
  beforeEach(() => {
    mode.memoryFacts = 'proactive';
    held.length = 0;
  });

  it('keeps the old words when the model rewords it with no quote', async () => {
    const { queue, mail } = drawn('Drivers need a badge.');
    answer({ key: 'dock-hours', fact: 'Doors open at 6:30 AM.' });
    await drain(queue, mail);
    expect(changed()).toEqual([]);
  });

  it('takes a real change quoted from the new mail', async () => {
    const { queue, mail } = drawn('Update: the dock now opens at 7 AM from Monday.');
    answer({
      key: 'dock-hours',
      fact: 'The QA Org dock opens at 7 AM.',
      quote: 'the dock now opens at 7 AM',
    });
    await drain(queue, mail);
    expect(changed()).toEqual(['The QA Org dock opens at 7 AM.']);
  });

  it('refuses a quote that is not in the mail', async () => {
    const { queue, mail } = drawn('Update: the dock now opens at 7 AM from Monday.');
    answer({
      key: 'dock-hours',
      fact: 'The dock opens at 9 AM.',
      quote: 'the dock now opens at 9 AM',
    });
    await drain(queue, mail);
    expect(changed()).toEqual([]);
  });

  it('finds a true quote whatever its spacing, case or HTML entities', async () => {
    const { queue, mail } = drawn('Bob &amp; Ann say:\n the dock   NOW opens at 7 AM.');
    answer({
      key: 'dock-hours',
      fact: 'The QA Org dock opens at 7 AM.',
      quote: 'bob & ann say: the dock now opens at 7 am',
    });
    await drain(queue, mail);
    expect(changed()).toEqual(['The QA Org dock opens at 7 AM.']);
  });

  it('takes a short reply as the quote: "Sunday instead."', async () => {
    const { queue, mail } = drawn('Sunday instead.');
    answer({
      key: 'dock-hours',
      fact: 'The QA Org dock opens on Sunday.',
      quote: 'Sunday instead.',
    });
    await drain(queue, mail);
    expect(changed()).toEqual(['The QA Org dock opens on Sunday.']);
  });

  it('takes a quote from a sentence written without spaces', async () => {
    const { queue, mail } = drawn('搬入口は七時に開きます。');
    answer({ key: 'dock-hours', fact: 'The QA Org dock opens at 7.', quote: '七時に開きます' });
    await drain(queue, mail);
    expect(changed()).toEqual(['The QA Org dock opens at 7.']);
  });

  it('refuses a quote that is only part of a word', async () => {
    const { queue, mail } = drawn('Sunday instead.');
    answer({ key: 'dock-hours', fact: 'The dock opens daily.', quote: 'day instead' });
    await drain(queue, mail);
    expect(changed()).toEqual([]);
  });

  it('takes a true quote from formatted mail: a bold time before a full stop, a link', async () => {
    const { queue, mail } = drawn(
      '<p>The dock now opens at <b>7 AM</b>. See <a href="https://example.com/map">the map</a> for bay C.</p>',
    );
    answer({
      key: 'dock-hours',
      fact: 'The QA Org dock opens at 7 AM.',
      quote: 'opens at 7 AM. See the map for bay C',
    });
    await drain(queue, mail);
    expect(changed()).toEqual(['The QA Org dock opens at 7 AM.']);
  });

  it('refuses a quote of a header, such as the date, that is new in every message', async () => {
    const { queue, mail } = drawn('Drivers need a badge.');
    answer({ key: 'dock-hours', fact: 'Doors open at 6:30 AM.', quote: 'm2 date' });
    await drain(queue, mail);
    expect(changed()).toEqual([]);
  });

  it('refuses a quote of the signature every message repeats', async () => {
    const { queue, mail } = drawn('Drivers need a badge. QA Org line, 1 Example Street');
    answer({
      key: 'dock-hours',
      fact: 'The dock at 1 Example Street opens at 6:30.',
      quote: 'QA Org line, 1 Example Street',
    });
    await drain(queue, mail);
    expect(changed()).toEqual([]);
  });

  it('refuses a quote of the earlier email quoted below a reply', async () => {
    const { queue, mail } = drawn('Drivers need a badge.\n> The dock opens at 6:30 AM.');
    answer({
      key: 'dock-hours',
      fact: 'Doors open at 6:30 AM.',
      quote: 'The dock opens at 6:30 AM',
    });
    await drain(queue, mail);
    expect(changed()).toEqual([]);
  });

  it('refuses a change when Remember is pressed again with nothing new', async () => {
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    queue.done('t1', 10, ['m1']);
    held.push({ key: 'dock-hours', fact: 'The QA Org dock opens at 6:30 AM.', threadId: 't1' });
    answer({
      key: 'dock-hours',
      fact: 'Doors open at 6:30 AM.',
      quote: 'The dock opens at 6:30 AM',
    });
    const mail = mailOf({ m1: 10 }, [], { m1 }) as unknown as Mail;
    await rememberThreadNow(
      'box-a',
      queue,
      { threadId: 't1', date: 10 },
      mail,
      toText as unknown as ToText,
    );
    expect(aiText).toHaveBeenCalledTimes(1);
    expect(changed()).toEqual([]);
  });
});

describe('facts from another thread', () => {
  beforeEach(() => {
    mode.memoryFacts = 'proactive';
    held.length = 0;
  });

  it('never replaces a fact another thread noted under the same key', async () => {
    held.push({ key: 'dock-hours', fact: 'The Pier 9 dock opens at 5 AM.', threadId: 't0' });
    aiText.mockResolvedValueOnce(
      '[{"key":"dock-hours","fact":"The Pier 7 dock opens at 6:30 AM."}]',
    );
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10 }));
    expect(remember).toHaveBeenCalledWith(
      expect.objectContaining({ key: 'dock-hours-2', fact: 'The Pier 7 dock opens at 6:30 AM.' }),
    );
    expect(remember).toHaveBeenCalledTimes(1);
    held.length = 0;
  });

  it('never lands a new fact on a key this thread noted while looking for a free one', async () => {
    held.push(
      { key: 'dock-hours', fact: 'The Pier 9 dock opens at 5 AM.', threadId: 't0' },
      { key: 'dock-hours-2', fact: 'The Pier 7 dock opens at 6:30 AM.', threadId: 't1' },
    );
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    queue.done('t1', 10, ['m1']);
    queue.mark([{ threadId: 't1', date: 20 }]);
    aiText.mockResolvedValueOnce(
      '[{"key":"dock-hours","fact":"Drivers need a badge."},{"key":"dock-hours-2","fact":"Bay C closes at 2:45 PM.","quote":"bay C closes at 2:45 PM"},{"key":"dock-hours-2","fact":"Forklifts go back by 2:45 PM.","quote":"forklifts go back"}]',
    );
    const mail = mailOf({ m1: 10, m2: 20 }, [], {
      m1: 'The Pier 7 dock opens at 6:30 AM.',
      m2: 'Bay C closes at 2:45 PM. Forklifts go back by then.',
    });
    await drain(queue, mail);
    const keys = remember.mock.calls.map((call) => (call as unknown as [{ key: string }])[0].key);
    // The new fact and the repeated key each get a key nobody holds; the quoted change keeps its own.
    expect(keys).toEqual(['dock-hours-3', 'dock-hours-2', 'dock-hours-2-2']);
    held.length = 0;
  });

  it('drops a fact whose words another thread already holds', async () => {
    held.push({ key: 'dock-hours', fact: 'The Pier 9 dock opens at 5 AM.', threadId: 't0' });
    aiText.mockResolvedValueOnce('[{"key":"pier-9","fact":"the pier 9 dock opens at 5 AM."}]');
    const { queue } = sqliteQueue();
    queue.mark([{ threadId: 't1', date: 10 }]);
    await drain(queue, mailOf({ m1: 10 }));
    expect(remember).not.toHaveBeenCalled();
    held.length = 0;
  });
});

describe('rememberThreadNow', () => {
  const queue = () => ({ mark: vi.fn(), done: vi.fn(), readKeys: () => undefined });
  const thread = { threadId: 't2', date: 9 };
  const mail = (bodies: Record<string, string> = {}) =>
    mailOf({ m1: 9 }, [], bodies) as unknown as Mail;

  it('returns the facts kept, skips one memory refuses, and marks the thread done', async () => {
    mode.memoryFacts = 'button';
    aiText.mockResolvedValueOnce('[{"key":"a","fact":"A"},{"key":"b","fact":"B"}]');
    remember.mockImplementationOnce(async () => {
      const { ReasonError } = await import('../error-reasons');
      throw new ReasonError('memoryFull', { params: { max: 1 } });
    });
    const q = queue();
    expect(
      await rememberThreadNow(
        'box-a',
        q as unknown as FactQueue,
        thread,
        mail(),
        toText as unknown as ToText,
      ),
    ).toEqual([{ key: 'b', fact: 'B' }]);
    expect(q.done).toHaveBeenCalledWith('t2', 9, ['m1']);
  });

  it('returns the text a fact replaced, so an undo can restore it', async () => {
    mode.memoryFacts = 'button';
    held.push({ key: 'a', fact: 'old', threadId: 't2' });
    aiText.mockResolvedValueOnce('[{"key":"a","fact":"new","quote":"it is new now"}]');
    expect(
      await rememberThreadNow(
        'box-a',
        queue() as unknown as FactQueue,
        thread,
        mail({ m1: 'It is new now.' }),
        toText as unknown as ToText,
      ),
    ).toEqual([{ key: 'a', fact: 'new', previous: { fact: 'old', threadId: 't2' } }]);
    held.length = 0;
  });

  it('remembering a thread twice adds no copy: the model sees its facts, a restated one is dropped', async () => {
    mode.memoryFacts = 'button';
    held.push({ key: 'lift', fact: 'The elevator is booked for Saturday.', threadId: 't2' });
    aiText.mockResolvedValueOnce(
      '[{"key":"elevator-date","fact":"the elevator is booked for saturday."},{"key":"lift","fact":"The elevator is booked for Sunday."}]',
    );
    expect(
      await rememberThreadNow(
        'box-a',
        queue() as unknown as FactQueue,
        thread,
        mail(),
        toText as unknown as ToText,
      ),
      // Sunday comes with no quote from the mail, so the noted fact stays as it was.
    ).toEqual([]);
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
      mail(),
      toText as unknown as ToText,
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
      await rememberThreadNow(
        'box-a',
        queue() as unknown as FactQueue,
        thread,
        mail(),
        toText as unknown as ToText,
      ),
    ).toEqual([]);
    expect(remember).not.toHaveBeenCalled();
    held.length = 0;
  });

  it('shares one model call with a drain already drawing the same thread', async () => {
    mode.memoryFacts = 'button';
    aiText.mockResolvedValue('[{"key":"k","fact":"F"}]');
    const drain = drainFacts(
      'box-a',
      {
        due: () => [{ threadId: 't2', newest: 9, extracted: 0 }],
        readKeys: () => undefined,
        done: vi.fn(),
      } as unknown as FactQueue,
      mail(),
      toText as unknown as ToText,
    );
    const now = rememberThreadNow(
      'box-a',
      queue() as unknown as FactQueue,
      thread,
      mail(),
      toText as unknown as ToText,
    );
    await Promise.all([drain, now]);
    expect(aiText).toHaveBeenCalledTimes(1);
    aiText.mockReset();
  });

  it('makes no model call for a thread that holds only a draft', async () => {
    mode.memoryFacts = 'button';
    const q = queue();
    const draftOnly = mailOf({}, ['d1']) as unknown as Mail;
    expect(
      await rememberThreadNow(
        'box-a',
        q as unknown as FactQueue,
        thread,
        draftOnly,
        toText as unknown as ToText,
      ),
    ).toEqual([]);
    expect(aiText).not.toHaveBeenCalled();
    expect(q.done).toHaveBeenCalledWith('t2', 9, []);
  });

  it('refuses with facts off, without a model call', async () => {
    mode.memoryFacts = 'off';
    const q = queue();
    await expect(
      rememberThreadNow(
        'box-a',
        q as unknown as FactQueue,
        thread,
        mail(),
        toText as unknown as ToText,
      ),
    ).rejects.toThrow();
    expect(aiText).not.toHaveBeenCalled();
    expect(q.done).not.toHaveBeenCalled();
  });
});
