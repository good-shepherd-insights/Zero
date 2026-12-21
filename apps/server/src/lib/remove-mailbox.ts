import { clearMailboxChatData } from './chat-attachments';
import { getZeroAgent } from './server-utils';
import { clearPrompts } from './prompt-store';

/**
 * Deletes mailboxes with their mail, AI memory and chat data, the way every mailbox removal goes.
 * `deleteRows` removes the connection rows, and the database drops their AI facts and shares with
 * them. The rest is wiped a few minutes later by each mailbox itself. That is queued before the
 * rows go, so a failure between the two can't leave mail behind; a mailbox whose row is still
 * there then keeps everything.
 */
export const removeMailboxes = async (
  connectionIds: string[],
  deleteRows: () => Promise<unknown>,
) => {
  await Promise.all(
    connectionIds.map(async (id) =>
      // Without its login: a mailbox that needs reconnecting can still be removed.
      (await getZeroAgent(id, { initializeAuth: false })).scheduleWipe(),
    ),
  );
  await deleteRows();
  await Promise.all(connectionIds.flatMap((id) => [clearMailboxChatData(id), clearPrompts(id)]));
};
