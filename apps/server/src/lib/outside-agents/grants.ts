import {
  agentCall,
  agentGrant,
  agentGrantMailbox,
  connection,
  userSettings,
} from '../../db/schema';
import { and, eq, gt, inArray, isNull, lt, or } from 'drizzle-orm';
import { AGENT_PERMISSIONS, agentsConfig } from './config';
import { ReasonError } from '../error-reasons';
import { uncached, type DB } from '../../db';
import { z } from 'zod';

const DAY_MS = 24 * 60 * 60 * 1000;

const consent = z.object({
  name: z.string().trim().min(1).max(100),
  publisher: z.string().max(253).nullable(),
  permissions: z.array(z.enum(AGENT_PERMISSIONS)).nonempty(),
  mailboxIds: z.array(z.string()).nonempty(),
  days: z.number().refine((days) => agentsConfig.endsAfterDays.includes(days)),
});
export type AgentConsent = z.input<typeof consent>;

/** Saves what `userId` allowed an outside agent; refused unless they hold every mailbox named. */
export const allowAgent = async (db: DB, userId: string, input: AgentConsent) => {
  const { name, publisher, days, ...allowed } = consent.parse(input);
  const mailboxIds = [...new Set(allowed.mailboxIds)];
  const createdAt = new Date();
  const id = crypto.randomUUID();
  return db.transaction(async (tx) => {
    const held = await tx
      .select({ connectionId: connection.id })
      .from(connection)
      .where(and(eq(connection.userId, userId), inArray(connection.id, mailboxIds)));
    if (held.length !== mailboxIds.length) throw new ReasonError('notThisMailbox');
    await tx.insert(agentGrant).values({
      id,
      userId,
      name,
      publisher,
      permissions: [...new Set(allowed.permissions)],
      createdAt,
      expiresAt: new Date(createdAt.getTime() + days * DAY_MS),
    });
    await tx.insert(agentGrantMailbox).values(held.map((row) => ({ ...row, grantId: id })));
    return id;
  });
};

/** Ends a grant of `userId`'s from its next call on; false when it had ended or isn't theirs. */
export const endGrant = async (db: Pick<DB, 'update'>, userId: string, grantId: string) => {
  const ended = await db
    .update(agentGrant)
    .set({ endedAt: new Date() })
    .where(
      and(eq(agentGrant.id, grantId), eq(agentGrant.userId, userId), isNull(agentGrant.endedAt)),
    )
    .returning({ id: agentGrant.id });
  return ended.length > 0;
};

/**
 * A grant that still holds, with its person's stored settings and the mailboxes it covers that they
 * still hold; undefined once it ended. One read, never from Hyperdrive's cache.
 */
export const openGrant = async (db: Pick<DB, 'select'>, grantId: string) => {
  const rows = await db
    .select({
      userId: agentGrant.userId,
      permissions: agentGrant.permissions,
      settings: userSettings.settings,
      mailbox: { id: connection.id, userId: connection.userId, email: connection.email },
    })
    .from(agentGrant)
    .leftJoin(userSettings, eq(userSettings.userId, agentGrant.userId))
    .leftJoin(agentGrantMailbox, eq(agentGrantMailbox.grantId, agentGrant.id))
    .leftJoin(
      connection,
      and(
        eq(connection.id, agentGrantMailbox.connectionId),
        eq(connection.userId, agentGrant.userId),
      ),
    )
    .where(
      and(
        eq(agentGrant.id, grantId),
        isNull(agentGrant.endedAt),
        gt(agentGrant.expiresAt, new Date()),
        uncached,
      ),
    );
  const [grant] = rows;
  return (
    grant && {
      userId: grant.userId,
      permissions: grant.permissions,
      settings: grant.settings,
      mailboxes: rows.flatMap(({ mailbox }) => mailbox ?? []),
    }
  );
};

export type OpenGrant = NonNullable<Awaited<ReturnType<typeof openGrant>>>;

/** Forgets calls, and grants that ended, past `keepLogDays`; run by the daily sweep. */
export const sweepAgentGrants = async (db: Pick<DB, 'delete'>) => {
  const before = new Date(Date.now() - agentsConfig.keepLogDays * DAY_MS);
  await db.delete(agentCall).where(lt(agentCall.createdAt, before));
  await db
    .delete(agentGrant)
    .where(or(lt(agentGrant.endedAt, before), lt(agentGrant.expiresAt, before)));
};
