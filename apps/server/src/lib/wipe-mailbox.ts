import { unrouteMailbox, type RoutedMailbox } from './mail-providers';
import { meaningConfig, meaningIndex } from './memory/meaning';
import { clearMailboxChatData } from './chat-attachments';
import { clearPrompts } from './prompt-store';
import { ourAi } from './ai/memory-gate';
import { vectorId } from './ai/vectors';
import { env } from '../env';

const deletePrefix = async (prefix: string) => {
  let deleted = 0;
  let cursor: string | undefined;
  do {
    const page = await env.THREADS_BUCKET.list({ prefix, cursor });
    if (page.objects.length) await env.THREADS_BUCKET.delete(page.objects.map((o) => o.key));
    deleted += page.objects.length;
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return deleted;
};

/**
 * Deletes what a removed mailbox left outside the database and its own storage: stored mail (its
 * thread snapshots and the `prefixes` its provider wrote under), the vectors made from it, its AI
 * chats and prompts, and last the `route` its provider keeps to its address. Safe to run again
 * after a partial failure.
 */
export const wipeMailbox = async (
  connectionId: string,
  {
    prefixes,
    threadIds,
    messageIds,
    route,
  }: Record<'prefixes' | 'threadIds' | 'messageIds', string[]> & { route?: RoutedMailbox },
) => {
  // An empty one would list every mailbox's mail.
  if (!connectionId || prefixes.some((prefix) => !prefix)) throw new Error('No mailbox to wipe');
  // Vectors first: their ids are only in the mailbox's own storage, which goes last.
  await meaningIndex(ourAi({ orgId: null, connectionId, userId: '' })).remove(messageIds);
  const { deleteBatch } = meaningConfig;
  for (let i = 0; i < threadIds.length; i += deleteBatch)
    await env.VECTORIZE.deleteByIds(
      await Promise.all(
        threadIds.slice(i, i + deleteBatch).map((id) => vectorId(connectionId, id)),
      ),
    );
  let objects = 0;
  for (const prefix of [`${connectionId}/`, ...prefixes]) objects += await deletePrefix(prefix);
  await clearMailboxChatData(connectionId);
  await clearPrompts(connectionId);
  if (route) await unrouteMailbox(route);
  return { objects, threads: threadIds.length, messages: messageIds.length };
};
