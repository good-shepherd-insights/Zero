import { mailboxMemoryStore } from '../ai/context';
import { orgShareStore } from '../ai/context/shared';
import type { FactQueue } from './fact-queue';
import type { AiScope } from '../ai/scope';
import { withDb } from '../server-utils';
import { meaningIndex } from './meaning';

/**
 * Forgets what the AI learned from a mailbox: its message vectors, its facts and its fact queue.
 * The mail stays; vectors come back only as the mail's threads are worked on again, and facts only
 * when the user asks, or uses a thread in proactive mode.
 */
export const forgetMemory = async (scope: AiScope, messageIds: string[], queue: FactQueue) => {
  await meaningIndex(scope).remove(messageIds);
  await withDb(async (db) => {
    await mailboxMemoryStore(db, scope).forgetAll();
    await orgShareStore(db, scope).unshareFacts();
  });
  queue.clear();
};
