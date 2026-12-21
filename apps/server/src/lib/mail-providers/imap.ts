import { tokenAuth, type Connection, type MailProvider } from './types';
import { ImapMailManager, imapRawPrefix } from '../driver/imap';
import { imapConnectionsRouter } from '../../trpc/routes/imap';
import type { ImapManagerSettings } from '../driver/types';
import { IMAP_TOKEN_MARKER } from '../connection-status';
import { connectionImap } from '../../db/schema';
import { createDb } from '../../db';
import { eq } from 'drizzle-orm';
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

export const imap = {
  id: 'imap' as const,
  capabilities: {
    searchSyntax: 'imap',
    categories: 'assigned',
    scheduledRecovery: true,
    pushSubscription: false,
    crossMailboxReplies: true,
    labels: { noun: 'folders', create: true, open: 'filter' },
    connect: 'server-settings',
    reconnect: 'server-settings',
    heldByBusiness: false,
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
    return new ImapMailManager({
      auth,
      settings: settingsFromRow({ ...conn, accessToken: auth.accessToken }, row),
      storage,
    });
  },
} satisfies MailProvider;
