import { clearMailboxChatData } from './chat-attachments';
import { getZeroAgent } from './server-utils';

/**
 * Deletes a mailbox with its AI memory and chat data, the way every mailbox removal goes.
 * `deleteRow` removes the connection row; the memory goes before it, while the mailbox still
 * resolves (if the delete then fails, the vectorize workflow writes the missing vectors again).
 */
export const removeMailbox = async (connectionId: string, deleteRow: () => Promise<unknown>) => {
  await (await getZeroAgent(connectionId)).forgetMemory();
  await deleteRow();
  await clearMailboxChatData(connectionId);
};
