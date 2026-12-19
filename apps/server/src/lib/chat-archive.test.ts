import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';

/** R2 in memory: just what the chat files use. */
const objects = new Map<string, { body: string; customMetadata?: Record<string, string> }>();
const object = (key: string) => {
  const stored = objects.get(key);
  return (
    stored && {
      key,
      uploaded: new Date(0),
      customMetadata: stored.customMetadata,
      httpMetadata: {},
      text: async () => stored.body,
      arrayBuffer: async () => new TextEncoder().encode(stored.body).buffer,
    }
  );
};
const bucket = {
  get: async (key: string) => object(key) ?? null,
  put: async (
    key: string,
    body: string | ArrayBuffer,
    options?: { customMetadata?: Record<string, string> },
  ) =>
    void objects.set(key, {
      body: typeof body === 'string' ? body : new TextDecoder().decode(body),
      customMetadata: options?.customMetadata,
    }),
  list: async ({ prefix }: { prefix: string }) => ({
    objects: [...objects.keys()].filter((key) => key.startsWith(prefix)).map(object),
    truncated: false,
  }),
  delete: async (keys: string[]) => keys.forEach((key) => objects.delete(key)),
};
vi.mock('../env', () => ({
  env: { THREADS_BUCKET: bucket, VITE_PUBLIC_BACKEND_URL: 'https://api.test' },
}));
vi.mock('./ai-models', () => ({ logAiCall: vi.fn() }));
vi.mock('./ai-access', () => ({ limitAi: vi.fn() }));

const { archiveChats, attachmentUrl, deleteAllAttachments, readAttachment, resolveFilesForModel } =
  await import('./chat-attachments');

const file = '00000000-0000-4000-8000-000000000001';
const otherFile = '00000000-0000-4000-8000-000000000002';

describe('archiveChats', () => {
  it("keeps a removed member's chats under their own id, out of the mailbox's next owner's reach", async () => {
    // bo's mailbox (moving to the admin), another mailbox in bo's org, one in another org.
    for (const box of ['bo-box', 'cy-box', 'dee-box']) {
      await bucket.put(`chat-attachments/${box}/${file}`, `pdf of ${box}`, {
        customMetadata: { name: 'r.pdf' },
      });
      await bucket.put(`chat-attachments/${box}/${file}.md`, `# ${box}`);
    }
    await bucket.put(`chat-attachments/bo-box/${otherFile}`, 'png');

    const chat = JSON.stringify([
      { id: 'm1', role: 'user', parts: [{ type: 'text', text: 'hi' }] },
    ]);
    await archiveChats('bo', 'bo-box', [chat]);
    await deleteAllAttachments('bo-box'); // what the agent's clear does next

    const archived = [...objects.keys()].filter((key) => key.startsWith('chat-archive/'));
    expect(archived.filter((key) => !key.endsWith('.json')).sort()).toEqual([
      `chat-archive/bo/bo-box/files/${file}`,
      `chat-archive/bo/bo-box/files/${file}.md`,
      `chat-archive/bo/bo-box/files/${otherFile}`,
    ]);
    const [transcript] = archived.filter((key) => key.endsWith('.json'));
    expect(transcript).toMatch(/^chat-archive\/bo\/bo-box\/.+\.json$/);
    expect(JSON.parse(objects.get(transcript!)!.body)).toEqual([JSON.parse(chat)]);
    expect(objects.get(`chat-archive/bo/bo-box/files/${file}`)?.customMetadata).toEqual({
      name: 'r.pdf',
    });

    // The admin now holds bo-box: its file route and its chat read nothing of bo's.
    expect(await readAttachment('bo-box', file)).toBeNull();
    const { parts } = await resolveFilesForModel('bo-box', {
      id: 'm2',
      role: 'user',
      parts: [{ type: 'file', mediaType: 'application/pdf', url: attachmentUrl('bo-box', file) }],
    });
    expect(parts).toEqual([]);

    // Other mailboxes, in bo's org or another, keep their own files and nothing was copied from them.
    for (const box of ['cy-box', 'dee-box'])
      expect(await (await readAttachment(box, file))?.text()).toBe(`pdf of ${box}`);
    expect(archived.some((key) => key.includes('cy-box') || key.includes('dee-box'))).toBe(false);
  });

  it('writes no transcript when there are no chats', async () => {
    objects.clear();
    await archiveChats('bo', 'bo-box', []);
    expect([...objects.keys()]).toEqual([]);
  });
});

/** Every server source file, tests excluded. */
const sources = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });

describe('chat archive reach', () => {
  it('is named only where it is written: no route or agent reads it', () => {
    const naming = sources(join(__dirname, '..'))
      .filter((path) => readFileSync(path, 'utf8').includes('chat-archive'))
      .map((path) => path.slice(path.indexOf('src/')));
    expect(naming).toEqual(['src/lib/chat-attachments.ts']);
    const own = readFileSync(join(__dirname, 'chat-attachments.ts'), 'utf8');
    expect(own.match(/chat-archive/g)).toHaveLength(1);
    expect(own.match(/\bARCHIVE\b/g)).toHaveLength(2); // its definition and the archive's put path
  });
});
