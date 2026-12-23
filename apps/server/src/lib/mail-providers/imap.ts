import { disconnectedTokens, IMAP_TOKEN_MARKER } from '../connection-status';
import { tokenAuth, type Connection, type MailProvider } from './types';
import { ImapMailManager, imapRawPrefix } from '../driver/imap';
import { imapConnectionsRouter } from '../../trpc/routes/imap';
import { connection, connectionImap } from '../../db/schema';
import type { ImapManagerSettings } from '../driver/types';
import { and, eq, exists } from 'drizzle-orm';
import { withDb } from '../server-utils';
import { logError } from '../log-error';
import { createDb } from '../../db';
import { env } from '../../env';

/** Builds the driver's IMAP settings from a `mail0_connection_imap` row. */
const settingsFromRow = (
  conn: Connection,
  row: typeof connectionImap.$inferSelect,
): ImapManagerSettings => ({
  connectionId: conn.id,
  displayName: conn.name,
  imap: {
    host: row.imapHost,
    port: row.imapPort,
    security: row.imapSecurity,
    username: row.imapUsername,
  },
  smtp: {
    host: row.smtpHost,
    port: row.smtpPort,
    security: row.smtpSecurity,
    username: row.smtpUsername,
  },
  authMethod: row.authMethod,
  oauthProvider: row.oauthProvider,
  secret: { ciphertext: row.encryptedSecret, iv: row.iv, keyVersion: row.keyVersion },
  accessToken:
    row.authMethod === 'xoauth2' && conn.accessToken !== IMAP_TOKEN_MARKER
      ? conn.accessToken
      : null,
  serverSavesSent: row.serverSavesSent,
  // Persists a refresh token the OAuth provider rotated.
  onSecretRotated: async (secret) => {
    const { db, conn: pg } = createDb(env.HYPERDRIVE.connectionString);
    try {
      await db
        .update(connectionImap)
        .set({
          encryptedSecret: secret.ciphertext,
          iv: secret.iv,
          keyVersion: secret.keyVersion,
          updatedAt: new Date(),
        })
        .where(eq(connectionImap.connectionId, conn.id));
    } finally {
      await pg.end();
    }
  },
});

/**
 * Marks the mailbox for reconnect, unless it was given another password or token than `settings`
 * holds. Never throws: the driver is already reporting the refusal.
 */
export const markImapRefused = ({ connectionId, secret }: ImapManagerSettings) =>
  withDb((db) =>
    db
      .update(connection)
      .set({ ...disconnectedTokens, updatedAt: new Date() })
      .where(
        and(
          eq(connection.id, connectionId),
          exists(
            db
              .select({ id: connectionImap.connectionId })
              .from(connectionImap)
              .where(
                and(
                  eq(connectionImap.connectionId, connectionId),
                  eq(connectionImap.encryptedSecret, secret.ciphertext),
                ),
              ),
          ),
        ),
      ),
  ).then(
    () => {},
    (error: unknown) => void logError('reconnect mark', error, undefined, { id: connectionId }),
  );

export const imap = {
  id: 'imap' as const,
  capabilities: {
    searchSyntax: 'imap',
    categories: 'assigned',
    scheduledRecovery: true,
    pushSubscription: false,
    crossMailboxReplies: true,
    labels: { noun: 'folders', create: true, color: false, open: 'filter' },
    connect: 'server-settings',
    reconnect: 'server-settings',
    heldByBusiness: false,
    holds: ['undo', 'later'],
    tagsFolders: true,
    keepsProfile: false,
    recall: false,
  },
  available: (env) => env.IMAP_ENABLED === 'true',
  setup: imapConnectionsRouter,
  stores: (conn) => [imapRawPrefix(conn.id)],
  async open(conn, { db, storage }) {
    const row = await db.query.connectionImap.findFirst({
      where: eq(connectionImap.connectionId, conn.id),
    });
    if (!row) throw new Error('IMAP connection settings are missing');
    const auth = await tokenAuth(conn);
    const settings = settingsFromRow({ ...conn, accessToken: auth.accessToken }, row);
    // The driver replaces `secret` when it rotates, so it is read when the login is refused.
    settings.onRefused = () => markImapRefused(settings);
    return new ImapMailManager({ auth, settings, storage });
  },
} satisfies MailProvider;
