import { beforeEach, describe, expect, it, vi } from 'vitest';

const clearChatData = vi.fn();
const holdChats = vi.fn(async (_hold: { id: string; userId: string }) => {});
const settleChats = vi.fn(async (_hold: { id: string; userId: string }) => {});
const idFromName = vi.fn((name: string) => `id:${name}`);
const get = vi.fn(() => ({ holdChats, settleChats, clearChatData }));

const bucketGet = vi.fn(async (key: string) => ({ text: async () => `markdown of ${key}` }));
const bucketPut = vi.fn();
const toMarkdown = vi.fn();
vi.mock('../env', () => ({
  env: {
    ZERO_AGENT: { idFromName, get },
    VITE_PUBLIC_BACKEND_URL: 'https://api.test',
    THREADS_BUCKET: { get: bucketGet, put: bucketPut },
    AI: { toMarkdown },
  },
}));

const logAiCall = vi.fn();
vi.mock('./ai-models', () => ({ logAiCall }));
const limitAi = vi.fn(async () => {});
vi.mock('./ai-access', () => ({ limitAi }));

const { moveWithoutChats, clearMailboxChatData, resolveFilesForModel, storeAttachment } =
  await import('./chat-attachments');

describe('clearMailboxChatData', () => {
  beforeEach(() => vi.clearAllMocks());

  it('clears only the named mailbox chat agent', async () => {
    await clearMailboxChatData('mailbox-1');
    expect(idFromName.mock.calls).toEqual([['mailbox-1']]);
    expect(get.mock.calls).toEqual([['id:mailbox-1']]);
    expect(clearChatData).toHaveBeenCalledTimes(1);
  });
});

describe('moveWithoutChats', () => {
  beforeEach(() => vi.clearAllMocks());
  const move = vi.fn(async () => 'moved');
  const run = () =>
    moveWithoutChats({ connectionIds: ['mailbox-1'], userId: 'bo', name: 'removal-1' }, move);

  it('holds the chat, moves, then settles; the agent aborting itself after it is no failure', async () => {
    settleChats.mockRejectedValueOnce(new Error('destroyed'));
    expect(await run()).toBe('moved');
    const [{ id, userId }] = holdChats.mock.calls[0]!;
    expect(userId).toBe('bo');
    expect(id).toMatch(/^removal-1-./);
    expect(settleChats).toHaveBeenCalledWith({ id, userId });
    expect(holdChats.mock.invocationCallOrder[0]).toBeLessThan(move.mock.invocationCallOrder[0]!);
    expect(move.mock.invocationCallOrder[0]).toBeLessThan(settleChats.mock.invocationCallOrder[0]!);
    // Another attempt archives under its own name.
    await run();
    expect(holdChats.mock.calls[1]![0].id).not.toBe(id);
  });

  it('stops the move when the archive fails, and still settles', async () => {
    holdChats.mockRejectedValueOnce(new Error('r2 down'));
    await expect(run()).rejects.toThrow('r2 down');
    expect(move).not.toHaveBeenCalled();
    expect(settleChats).toHaveBeenCalledOnce();
  });

  it('keeps a move that worked when settling fails: the agent does that itself later', async () => {
    settleChats.mockRejectedValueOnce(new Error('offline'));
    expect(await run()).toBe('moved');
  });
});

describe('resolveFilesForModel', () => {
  const id = '00000000-0000-4000-8000-000000000000';
  const file = (url: string) => ({ type: 'file' as const, mediaType: 'application/pdf', url });

  it("reads only this mailbox's own files, never another mailbox's or a foreign URL", async () => {
    const { parts } = await resolveFilesForModel('mailbox-1', {
      id: 'm1',
      role: 'user',
      parts: [
        { type: 'text', text: 'see attached' },
        file(`https://api.test/api/chat-attachments/mailbox-1/${id}`),
        file(`https://api.test/api/chat-attachments/mailbox-2/${id}`),
        file('https://evil.test/x.pdf'),
      ],
    });
    expect(parts.map((part) => part.type)).toEqual(['text', 'file']);
    expect(bucketGet.mock.calls).toEqual([[`chat-attachments/mailbox-1/${id}.md`]]);
  });
});

describe('storeAttachment', () => {
  beforeEach(() => vi.clearAllMocks());
  const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
  const scope = { orgId: 'org-a', connectionId: 'mailbox-1', userId: 'user-1' };
  const work = { scope, perMinute: 5 };

  it("stores a document's Workers AI Markdown beside the original", async () => {
    toMarkdown.mockResolvedValueOnce({ format: 'markdown', data: '# Report' });
    await storeAttachment(work, pdf);
    expect(toMarkdown.mock.calls[0][0].name).toBe('report.pdf');
    expect(logAiCall).toHaveBeenCalledWith(scope, 'readFile');
    expect(limitAi).toHaveBeenCalledWith(work);
    expect(bucketPut.mock.calls.map(([key]) => key.endsWith('.md'))).toEqual([false, true]);
    expect(bucketPut.mock.calls[1][1]).toBe('# Report');
  });

  it('stores nothing when the converter refuses the file', async () => {
    toMarkdown.mockResolvedValueOnce({ format: 'error', error: 'unsupported' });
    await expect(storeAttachment(work, pdf)).rejects.toThrow('Could not read report.pdf');
    expect(bucketPut).not.toHaveBeenCalled();
  });
});

describe('storeAttachment AI usage', () => {
  it('counts a document against the plan, and stores nothing when the plan is spent', async () => {
    vi.clearAllMocks();
    limitAi.mockRejectedValueOnce(new Error('rateLimited'));
    const work = {
      scope: { orgId: 'org-a', connectionId: 'mailbox-1', userId: 'u' },
      perMinute: 1,
    };
    const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
    await expect(storeAttachment(work, pdf)).rejects.toThrow('rateLimited');
    expect(toMarkdown).not.toHaveBeenCalled();
    expect(bucketPut).not.toHaveBeenCalled();
  });

  it('never counts an image, which goes to the model as it is', async () => {
    vi.clearAllMocks();
    const work = {
      scope: { orgId: 'org-a', connectionId: 'mailbox-1', userId: 'u' },
      perMinute: 1,
    };
    await storeAttachment(work, new File(['png'], 'a.png', { type: 'image/png' }));
    expect(limitAi).not.toHaveBeenCalled();
  });
});
