import { memberBusiness } from '../teams';
import { connection } from '../../db/schema';
import { and, eq } from 'drizzle-orm';
import type { DB } from '../../db';

/**
 * Whose AI data a call may touch: one mailbox, the user holding it, and that user's business
 * when the mailbox is on one of its domains. Every AI store keys and filters on this, never on a
 * bare connection or org id.
 */
export type AiScope = { orgId: string | null; connectionId: string; userId: string };

export class AiScopeError extends Error {
  constructor() {
    super('This mailbox is not yours');
  }
}

/** The scope for `userId` acting on `connectionId`; throws unless that user holds the mailbox. */
export const resolveAiScope = async (
  db: Pick<DB, 'select'>,
  userId: string,
  connectionId: string,
): Promise<AiScope> => {
  const [mailbox] = await db
    .select({ email: connection.email })
    .from(connection)
    .where(and(eq(connection.id, connectionId), eq(connection.userId, userId)));
  if (!mailbox) throw new AiScopeError();
  const [business] = await memberBusiness(db, { userId, email: mailbox.email });
  return { orgId: business?.id ?? null, connectionId, userId };
};
