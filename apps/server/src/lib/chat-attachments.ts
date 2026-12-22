import { limitAi, type AiWork } from './ai-access';
import archiveConfig from './archive.json';
import { logAiCall } from './ai-models';
import { logError } from './log-error';
import type { UIMessage } from 'ai';
import { env } from '../env';
import { z } from 'zod';

/**
 * Files attached to AI chat messages. Stored in R2 under the mailbox
 * (connection) they were uploaded to, so the chat agent for that mailbox is
 * the only one that can resolve them.
 *
 * Images go to the model as-is. Everything else is converted to Markdown once
 * at upload time (Workers AI toMarkdown) and stored alongside the original.
 */

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const MAX_MARKDOWN_CHARS = 100_000;
const PREFIX = 'chat-attachments';
const ARCHIVE = 'chat-archive';
/** How long archived chats are kept; null keeps them. Nothing deletes them yet. */
export const archiveRetentionDays = z
  .object({ retentionDays: z.number().int().min(1).nullable() })
  .parse(archiveConfig).retentionDays;

const NATIVE_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const TEXT_TYPES = new Set(['text/plain', 'text/markdown', 'text/csv', 'application/json']);
/** Read as text as they are. */
const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'json', 'yaml', 'yml', 'csv', 'tsv']);
/**
 * Converted by Workers AI's toMarkdown: the documents among the formats the account's
 * /ai/tomarkdown/supported listed on 2026-12-19 (images go to the model as they are).
 */
const PARSEABLE_EXTENSIONS = new Set([
  'pdf',
  'docx',
  'odt',
  'xlsx',
  'xlsm',
  'xlsb',
  'xls',
  'ods',
  'numbers',
  'et',
  'pptx',
  'pptm',
  'ppsx',
  'ppsm',
  'potx',
  'odp',
  'otp',
  'html',
  'htm',
  'xml',
]);

/** A document's Markdown from Workers AI; throws the converter's own error when it refuses. */
const toMarkdown = async (work: AiWork, name: string, blob: Blob) => {
  await limitAi(work);
  logAiCall(work.scope, 'readFile');
  const result = await env.AI.toMarkdown({ name, blob });
  if (result.format === 'error') throw new Error(`Could not read ${name}: ${result.error}`);
  return result.data;
};

export type StoredAttachment = { name: string; contentType: string; size: number; url: string };

const key = (connectionId: string, id: string) => `${PREFIX}/${connectionId}/${id}`;
const markdownKey = (connectionId: string, id: string) => `${key(connectionId, id)}.md`;

export const attachmentUrl = (connectionId: string, id: string) =>
  `${env.VITE_PUBLIC_BACKEND_URL}/api/chat-attachments/${connectionId}/${id}`;

const extension = (name: string) =>
  name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';

export function isSupportedAttachment(file: File): boolean {
  return (
    NATIVE_IMAGE_TYPES.has(file.type) ||
    TEXT_TYPES.has(file.type) ||
    file.type.startsWith('text/') ||
    TEXT_EXTENSIONS.has(extension(file.name)) ||
    PARSEABLE_EXTENSIONS.has(extension(file.name))
  );
}

export async function storeAttachment(work: AiWork, file: File): Promise<StoredAttachment> {
  const { connectionId } = work.scope;
  const id = crypto.randomUUID();
  const bytes = await file.arrayBuffer();
  const contentType = file.type || 'application/octet-stream';

  let markdown: string | null = null;
  if (!NATIVE_IMAGE_TYPES.has(contentType)) {
    markdown =
      TEXT_TYPES.has(contentType) ||
      contentType.startsWith('text/') ||
      TEXT_EXTENSIONS.has(extension(file.name))
        ? new TextDecoder().decode(bytes)
        : await toMarkdown(work, file.name, new Blob([bytes], { type: contentType }));
    markdown = markdown.slice(0, MAX_MARKDOWN_CHARS);
  }

  const metadata = { name: file.name };
  await Promise.all([
    env.THREADS_BUCKET.put(key(connectionId, id), bytes, {
      httpMetadata: { contentType },
      customMetadata: metadata,
    }),
    markdown !== null &&
      env.THREADS_BUCKET.put(markdownKey(connectionId, id), markdown, {
        httpMetadata: { contentType: 'text/markdown' },
      }),
  ]);

  return { name: file.name, contentType, size: file.size, url: attachmentUrl(connectionId, id) };
}

export async function readAttachment(connectionId: string, id: string) {
  return env.THREADS_BUCKET.get(key(connectionId, id));
}

const ID_PATTERN = /^[0-9a-f-]{36}$/;

/**
 * A chat message with its file parts resolved to what the model reads: images become data
 * URLs, documents become their Markdown as a text file. Only files belonging to `connectionId`
 * are resolved; anything else is dropped, so a client can't make the agent fetch arbitrary URLs
 * or another mailbox's files.
 */
export async function resolveFilesForModel(connectionId: string, message: UIMessage) {
  const prefix = attachmentUrl(connectionId, '');
  const parts = await Promise.all(
    message.parts.map(async (part): Promise<UIMessage['parts'][number] | null> => {
      if (part.type !== 'file') return part;
      if (!part.url.startsWith(prefix)) return null;
      const id = part.url.slice(prefix.length);
      if (!ID_PATTERN.test(id)) return null;
      const name = part.filename ?? 'attachment';

      if (NATIVE_IMAGE_TYPES.has(part.mediaType)) {
        const object = await readAttachment(connectionId, id);
        if (!object) return null;
        const base64 = bytesToBase64(new Uint8Array(await object.arrayBuffer()));
        return { ...part, url: `data:${part.mediaType};base64,${base64}` };
      }

      const markdown = await env.THREADS_BUCKET.get(markdownKey(connectionId, id));
      if (!markdown) return null;
      const text = `<attachment name="${name.replace(/"/g, "'")}">\n${await markdown.text()}\n</attachment>`;
      return {
        ...part,
        mediaType: 'text/plain',
        url: `data:text/plain;base64,${bytesToBase64(new TextEncoder().encode(text))}`,
      };
    }),
  );
  return { ...message, parts: parts.filter((part) => part !== null) };
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

/** Attachment ids referenced in serialized messages for this mailbox. */
export function referencedAttachmentIds(connectionId: string, ...texts: string[]): Set<string> {
  const pattern = new RegExp(`/api/chat-attachments/${connectionId}/([0-9a-f-]{36})`, 'g');
  const ids = new Set<string>();
  for (const text of texts) for (const match of text.matchAll(pattern)) ids.add(match[1]!);
  return ids;
}

/** Deletes attachments (original + Markdown) by id. */
export async function deleteAttachments(connectionId: string, ids: Iterable<string>) {
  const keys = [...ids].flatMap((id) => [key(connectionId, id), markdownKey(connectionId, id)]);
  for (let i = 0; i < keys.length; i += 1000) {
    await env.THREADS_BUCKET.delete(keys.slice(i, i + 1000));
  }
}

async function listObjects(prefix: string) {
  const objects: R2Object[] = [];
  let cursor: string | undefined;
  do {
    const page = await env.THREADS_BUCKET.list({ prefix, cursor, limit: 1000 });
    objects.push(...page.objects);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return objects;
}

async function listAttachments(connectionId: string) {
  const prefix = `${PREFIX}/${connectionId}/`;
  return (await listObjects(prefix))
    .map((object) => ({
      id: object.key.slice(prefix.length).replace(/\.md$/, ''),
      uploaded: object.uploaded,
    }))
    .filter(({ id }) => ID_PATTERN.test(id));
}

/**
 * Someone's chats on a mailbox that moves to someone else: copied, with their files, to R2
 * under their own id. Nothing reads the archive, so the mailbox's next holder can't. `moveId` is new
 * for each attempt, so none overwrites another's copy; the caller clears the chat afterwards.
 */
export async function archiveChats(
  userId: string,
  connectionId: string,
  moveId: string,
  chats: string[],
) {
  const from = `${PREFIX}/${connectionId}/`;
  const to = `${ARCHIVE}/${userId}/${connectionId}/${moveId}/`;
  for (const { key } of await listObjects(from)) {
    const object = await env.THREADS_BUCKET.get(key);
    if (object)
      await env.THREADS_BUCKET.put(
        `${to}files/${key.slice(from.length)}`,
        await object.arrayBuffer(),
        {
          httpMetadata: object.httpMetadata,
          customMetadata: object.customMetadata,
        },
      );
  }
  if (chats.length)
    await env.THREADS_BUCKET.put(`${to}chats.json`, `[${chats.join(',')}]`, {
      httpMetadata: { contentType: 'application/json' },
    });
}

/**
 * Runs `move`, which gives `userId`'s mailboxes to someone else, with their chats closed. The chats
 * are archived first (a failure stops the move) and cleared once the mailboxes have moved.
 * `name` says which move the archive is from.
 */
export const moveWithoutChats = async <T>(
  { connectionIds, userId, name }: { connectionIds: string[]; userId: string; name: string },
  move: () => Promise<T>,
) => {
  const hold = { id: `${name}-${crypto.randomUUID()}`, userId };
  try {
    for (const connectionId of connectionIds) await chatAgent(connectionId).holdChats(hold);
    return await move();
  } finally {
    for (const connectionId of connectionIds)
      await untilDestroyed(chatAgent(connectionId).settleChats(hold)).catch((error) =>
        // The mailbox has moved or not by now; its agent settles the hold itself later.
        logError('chat hold', error, undefined, { id: connectionId, level: 'warn' }),
      );
  }
};

const chatAgent = (connectionId: string) =>
  env.ZERO_AGENT.get(env.ZERO_AGENT.idFromName(connectionId));

/**
 * An agent that empties itself deletes everything, then aborts, which can fail the call that asked
 * with 'destroyed': that is success.
 */
const untilDestroyed = async (call: Promise<unknown>) => {
  try {
    await call;
  } catch (error) {
    if (!(error instanceof Error && error.message === 'destroyed')) throw error;
  }
};

/** Deletes a removed user's archived chats. */
export const clearChatArchive = async (userId: string) => {
  const keys = (await listObjects(`${ARCHIVE}/${userId}/`)).map((object) => object.key);
  for (let i = 0; i < keys.length; i += 1000)
    await env.THREADS_BUCKET.delete(keys.slice(i, i + 1000));
};

/**
 * Deletes attachments no conversation references. Files uploaded within
 * `graceMs` are kept: they may still be in the composer or a queued message.
 */
export async function sweepOrphanedAttachments(
  connectionId: string,
  referenced: Set<string>,
  graceMs: number,
): Promise<number> {
  const cutoff = Date.now() - graceMs;
  const orphans = new Set<string>();
  for (const { id, uploaded } of await listAttachments(connectionId)) {
    if (!referenced.has(id) && uploaded.getTime() < cutoff) orphans.add(id);
  }
  await deleteAttachments(connectionId, orphans);
  return orphans.size;
}

/** Deletes every attachment for a mailbox (e.g. when it's removed). */
export async function deleteAllAttachments(connectionId: string) {
  await deleteAttachments(
    connectionId,
    new Set((await listAttachments(connectionId)).map((o) => o.id)),
  );
}

/** Drops a mailbox's AI chat history and attachments. Never throws. */
export async function clearMailboxChatData(connectionId: string) {
  try {
    await untilDestroyed(chatAgent(connectionId).clearChatData());
  } catch (error) {
    console.warn('[chat] clearing chat data failed; deleting attachments directly', error);
    await deleteAllAttachments(connectionId).catch(() => {});
  }
}
