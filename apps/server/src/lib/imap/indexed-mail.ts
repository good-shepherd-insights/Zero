/**
 * Reads mail back out of an ImapIndexStore, for every driver that keeps one: the index says where
 * a message is and how it is labelled, `rawsOf` gets the bytes by message key.
 */
import type { ImapIndexStore, StoredMessage } from './imap-store';
import { parseRawMessage, toParsedMessage } from './message';
import type { IGetThreadResponse } from '../driver/types';
import { messageTags } from './message-tags';

type RawsOf = (messages: StoredMessage[]) => Promise<Map<string, Uint8Array>>;

export const readThread = async (
  store: ImapIndexStore,
  threadId: string,
  rawsOf: RawsOf,
): Promise<IGetThreadResponse> => {
  const stored = store.threadMessages(threadId);
  const raws = await rawsOf(stored);
  const labels = new Map<string, string>();
  const messages = [];
  for (const message of stored) {
    const raw = raws.get(message.key);
    if (!raw) continue;
    const { tags, unread, draft } = messageTags(store, message);
    for (const tag of tags) labels.set(tag.id, tag.name);
    messages.push(
      toParsedMessage(await parseRawMessage(raw), {
        id: message.key,
        threadId,
        tags,
        unread,
        isDraft: draft,
        internalDate: message.date,
      }),
    );
  }
  return {
    messages,
    latest: messages.findLast((message) => !message.isDraft),
    hasUnread: messages.some((message) => message.unread),
    totalReplies: messages.filter((message) => !message.isDraft).length,
    labels: [...labels].map(([id, name]) => ({ id, name })),
  };
};

/** One page of the drafts folder, newest thread first. */
export const readDrafts = async (
  store: ImapIndexStore,
  folder: string,
  { maxResults = 20, pageToken }: { maxResults?: number; pageToken?: string },
  rawsOf: RawsOf,
) => {
  const offset = Number(pageToken) || 0;
  const rows = store.threadsInFolder(folder, offset + maxResults + 1);
  const messages = rows
    .slice(offset, offset + maxResults)
    .flatMap((row) =>
      store
        .threadMessages(row.threadId)
        .filter((message) => message.locations.some((location) => location.folder === folder)),
    );
  const raws = await rawsOf(messages);
  const threads = [];
  for (const message of messages) {
    const raw = raws.get(message.key);
    if (!raw) continue;
    const parsed = toParsedMessage(await parseRawMessage(raw), {
      id: message.key,
      threadId: message.threadId,
      ...messageTags(store, message),
      isDraft: true,
    });
    threads.push({
      id: message.key,
      historyId: message.threadId,
      $raw: { ...parsed, decodedBody: undefined, attachments: undefined },
    });
  }
  return {
    threads,
    nextPageToken: rows.length > offset + maxResults ? String(offset + maxResults) : null,
  };
};
