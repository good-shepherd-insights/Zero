import { assertMailboxAllowance, MailboxLimitError } from '../usage';
import { connection, connectionImap } from '../../db/schema';
import { IMAP_TOKEN_MARKER } from '../connection-status';
import { sealToken } from '../crypto/stored-tokens';
import { withDb } from '../server-utils';
import { and, eq } from 'drizzle-orm';

export interface ImapConnectionInput {
  /** Used when the address is not connected yet. */
  id: string;
  email: string;
  name: string | null;
  /** XOAUTH2 access token, or IMAP_TOKEN_MARKER for password auth. */
  accessToken: string;
  accessTokenExpiresAt?: Date;
  settings: Omit<
    typeof connectionImap.$inferInsert,
    'connectionId' | 'createdAt' | 'updatedAt' | 'status' | 'lastError' | 'lastSyncAt'
  >;
}

/**
 * Creates or updates an IMAP connection and its settings in one transaction. Reconnecting an
 * existing address (same user + email) replaces the settings and restores the tokens. Refused
 * past the plan's imap allowance.
 */
export const upsertImapConnection = async (
  userId: string,
  input: ImapConnectionInput,
): Promise<{ id: string; created: boolean } | { refused: string }> => {
  const now = new Date();
  return withDb((db) =>
    db.transaction(async (tx) => {
      const existing = await tx.query.connection.findFirst({
        where: and(eq(connection.userId, userId), eq(connection.email, input.email)),
      });
      if (existing && existing.providerId !== 'imap')
        throw new Error('This address is already connected with another provider');
      const id = existing?.id ?? input.id;
      const tokens = {
        accessToken:
          input.accessToken === IMAP_TOKEN_MARKER
            ? input.accessToken
            : await sealToken(input.accessToken, { userId, email: input.email }),
        refreshToken: IMAP_TOKEN_MARKER,
        scope: input.settings.authMethod === 'xoauth2' ? 'imap:xoauth2' : 'imap:password',
        expiresAt: input.accessTokenExpiresAt ?? new Date(now.getTime() + 3600_000),
      };
      if (existing) {
        await tx
          .update(connection)
          .set({ ...tokens, name: input.name ?? undefined, updatedAt: now })
          .where(eq(connection.id, id));
      } else {
        try {
          await assertMailboxAllowance(tx, { userId, email: input.email, providerId: 'imap' });
        } catch (error) {
          if (error instanceof MailboxLimitError) return { refused: error.message };
          throw error;
        }
        await tx.insert(connection).values({
          id,
          userId,
          email: input.email,
          name: input.name,
          picture: null,
          providerId: 'imap',
          ...tokens,
          createdAt: now,
          updatedAt: now,
        });
      }
      const settings = {
        ...input.settings,
        status: 'active' as const,
        lastError: null,
        updatedAt: now,
      };
      await tx
        .insert(connectionImap)
        .values({ ...settings, connectionId: id, createdAt: now })
        .onConflictDoUpdate({ target: connectionImap.connectionId, set: settings });
      return { id, created: !existing };
    }),
  );
};

/** The IMAP settings of `connectionId`, only when that connection belongs to `userId`. */
export const findImapSettings = (userId: string, connectionId: string) =>
  withDb(async (db) => {
    const [row] = await db
      .select({ settings: connectionImap })
      .from(connectionImap)
      .innerJoin(connection, eq(connection.id, connectionImap.connectionId))
      .where(and(eq(connection.userId, userId), eq(connectionImap.connectionId, connectionId)));
    return row?.settings;
  });
