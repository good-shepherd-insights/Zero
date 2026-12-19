import { beforeEach, describe, expect, it, vi } from 'vitest';

const clearChatData = vi.fn();
const idFromName = vi.fn((name: string) => `id:${name}`);
const get = vi.fn(() => ({ clearChatData }));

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

const { clearMailboxChatData, resolveFilesForModel, storeAttachment } = await import('./chat-attachments');

describe('clearMailboxChatData', () => {
  beforeEach(() => vi.clearAllMocks());

  it('clears only the named mailbox chat agent', async () => {
    await clearMailboxChatData('mailbox-1');
    expect(idFromName.mock.calls).toEqual([['mailbox-1']]);
    expect(get.mock.calls).toEqual([['id:mailbox-1']]);
    expect(clearChatData).toHaveBeenCalledTimes(1);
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

  it("stores a document's Workers AI Markdown beside the original", async () => {
    toMarkdown.mockResolvedValueOnce({ format: 'markdown', data: '# Report' });
    await storeAttachment(scope, pdf);
    expect(toMarkdown.mock.calls[0][0].name).toBe('report.pdf');
    expect(logAiCall).toHaveBeenCalledWith(scope, 'readFile');
    expect(bucketPut.mock.calls.map(([key]) => key.endsWith('.md'))).toEqual([false, true]);
    expect(bucketPut.mock.calls[1][1]).toBe('# Report');
  });

  it('stores nothing when the converter refuses the file', async () => {
    toMarkdown.mockResolvedValueOnce({ format: 'error', error: 'unsupported' });
    await expect(storeAttachment(scope, pdf)).rejects.toThrow('Could not read report.pdf');
    expect(bucketPut).not.toHaveBeenCalled();
  });
});
