import { assertMailboxAllowance, lockMailboxes, MailboxLimitError } from '../usage';
import { connection, connectionImap } from '../../db/schema';
import { CredentialCipher } from '../crypto/credentials';
import { IMAP_TOKEN_MARKER } from '../connection-status';
import { sealToken } from '../crypto/stored-tokens';
import { withDb } from '../server-utils';
import { and, eq } from 'drizzle-orm';
import { env } from '../../env';

interface ImapConnectionInput {
  email: string;
  name: string | null;
  /** A reconnect keeps the mailbox's name; `name` is then only for a new one. */
  keepName?: boolean;
  /** The IMAP password or XOAUTH2 refresh token, sealed here under the mailbox's id. */
  secret: string;
  /** XOAUTH2 access token, or IMAP_TOKEN_MARKER for password auth. */
  accessToken: string;
  accessTokenExpiresAt?: Date;
  settings: Omit<
    typeof connectionImap.$inferInsert,
    | 'connectionId'
    | 'createdAt'
    | 'updatedAt'
    | 'status'
    | 'lastError'
    | 'lastSyncAt'
    | 'encryptedSecret'
    | 'iv'
    | 'keyVersion'
  >;
}

/**
 * Creates or updates an IMAP connection and its settings in one transaction. Reconnecting an
 * existing address (same user + email) replaces the settings and restores the tokens. Refused
 * when the address is connected with another provider, or past the plan's imap allowance; a
 * refusal writes nothing.
 */
export const upsertImapConnection = async (
  userId: string,
  input: ImapConnectionInput,
): Promise<
  { id: string; created: boolean } | { refused: 'addressOnOtherProvider' | 'mailboxLimit' }
> => {
  const cipher = new CredentialCipher(env.CREDENTIALS_ENCRYPTION_KEYS);
  if (!cipher.configured) throw new Error('Credential encryption is not configured');
  const now = new Date();
  return withDb((db) =>
    db.transaction(async (tx) => {
      // Two connects of one address take turns, so the second finds the first's row and updates it.
      await lockMailboxes(tx, 'imap', `user:${userId}`);
      const existing = await tx.query.connection.findFirst({
        where: and(eq(connection.userId, userId), eq(connection.email, input.email)),
      });
      if (existing && existing.providerId !== 'imap') return { refused: 'addressOnOtherProvider' };
      const id = existing?.id ?? crypto.randomUUID();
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
          .set({
            ...tokens,
            name: (!input.keepName && input.name) || undefined,
            updatedAt: now,
          })
          .where(eq(connection.id, id));
      } else {
        try {
          await assertMailboxAllowance(tx, { userId, email: input.email, providerId: 'imap' });
        } catch (error) {
          if (error instanceof MailboxLimitError) return { refused: 'mailboxLimit' };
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
      const secret = await cipher.encrypt(input.secret, id);
      const settings = {
        ...input.settings,
        encryptedSecret: secret.ciphertext,
        iv: secret.iv,
        keyVersion: secret.keyVersion,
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
