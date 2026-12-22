/**
 * A mailbox's chat while the mailbox changes hands: closed to everyone from before its row moves
 * until the old holder's chats are gone. Kept in the chat agent's own storage, so it outlives a
 * process that dies midway; the agent settles it by itself then.
 */
import { clearPrompts } from './prompt-store';
import { withFreshDb } from './server-utils';
import { connection } from '../db/schema';
import { eq } from 'drizzle-orm';

export type ChatHold = { id: string; userId: string };

const KEY = 'chat_hold';
type Storage = Pick<DurableObjectStorage, 'get' | 'put' | 'delete'>;

/** Seconds until the agent settles a hold whose move never came back to do it. */
export const SETTLE_AFTER_SECONDS = 5 * 60;

export const holdChat = (storage: Storage, hold: ChatHold) => storage.put(KEY, hold);
export const isHeld = async (storage: Storage) => !!(await storage.get(KEY));

/**
 * Ends `hold` by what the database says: still with the old holder, the move failed and
 * their chat opens again; else what they left is cleared (`clear` ends the hold with it).
 */
export const settleHold = async (
  storage: Storage,
  connectionId: string,
  hold: ChatHold,
  clear: () => Promise<void>,
) => {
  const held = await storage.get<ChatHold>(KEY);
  // A later move's hold is that move's to end. None at all: this one was settled as abandoned while
  // its move was still running, so what the old holder left may still be here.
  if (held && held.id !== hold.id) return;
  const mailbox = await withFreshDb((db) =>
    db.query.connection.findFirst({
      columns: { userId: true },
      where: eq(connection.id, connectionId),
    }),
  );
  if (mailbox?.userId === hold.userId) return void (await storage.delete(KEY));
  await clearPrompts(connectionId);
  await clear();
};
