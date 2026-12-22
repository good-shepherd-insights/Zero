import { and, eq, type SQL } from 'drizzle-orm';
import { connection } from '../../db/schema';
import { uncached, type DB } from '../../db';
import { memberBusiness } from '../teams';

/**
 * Whose AI data a call may touch: one mailbox, the user holding it, and that user's business
 * when the mailbox is on one of its domains. Every AI store keys and filters on this, never on a
 * bare connection or org id.
 */
export type AiScope = {
  orgId: string | null;
  connectionId: string;
  userId: string;
  /** Set only by memory-gate's ourAi, at our own AI's server entries: opens memory. */
  ourAi?: true;
};

export class AiScopeError extends Error {
  constructor() {
    super('This mailbox is not yours');
  }
}

export type Mailbox = { id: string; userId: string; email: string };

/** The scope of a mailbox row already loaded for the user who holds it. */
export const mailboxScope = async (db: Pick<DB, 'select'>, mailbox: Mailbox): Promise<AiScope> => {
  const [business] = await memberBusiness(db, mailbox);
  return { orgId: business?.id ?? null, connectionId: mailbox.id, userId: mailbox.userId };
};

const scopeWhere = async (db: Pick<DB, 'select'>, where: SQL | undefined) => {
  const [mailbox] = await db
    .select({ id: connection.id, userId: connection.userId, email: connection.email })
    .from(connection)
    .where(and(where, uncached));
  if (!mailbox) throw new AiScopeError();
  return mailboxScope(db, mailbox);
};

/** The scope for `userId` acting on `connectionId`; throws unless that user holds the mailbox. */
export const resolveAiScope = (db: Pick<DB, 'select'>, userId: string, connectionId: string) =>
  scopeWhere(db, and(eq(connection.id, connectionId), eq(connection.userId, userId)));

/** The scope of a mailbox's own background work, for whoever holds it; throws if it is gone. */
export const ownerAiScope = (db: Pick<DB, 'select'>, connectionId: string) =>
  scopeWhere(db, eq(connection.id, connectionId));
