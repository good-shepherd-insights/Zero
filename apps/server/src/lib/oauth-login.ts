import { symmetricDecrypt } from 'better-auth/crypto';
import { findMailProvider } from './mail-providers';
import { tokenAuth } from './mail-providers/types';
import { sealToken } from './crypto/stored-tokens';
import { account, connection } from '../db/schema';
import { withDb } from './server-utils';
import { logError } from './log-error';
import { and, eq } from 'drizzle-orm';
import type { DB } from '../db';
import { env } from '../env';

type Login = Pick<typeof connection.$inferInsert, 'userId' | 'email' | 'providerId' | 'scope'> & {
  accessToken: string;
  refreshToken: string;
  expiresAt: Date;
};

/**
 * Opens a mailbox for a login, or gives its mailbox a new one; returns its id. None if another
 * provider's mailbox has the address: that one keeps its own login.
 */
export const saveLogin = async (db: Pick<DB, 'insert'>, login: Login) => {
  const { userId, email, providerId, ...rest } = login;
  const saved = {
    ...rest,
    accessToken: await sealToken(login.accessToken, login),
    refreshToken: await sealToken(login.refreshToken, login),
    updatedAt: new Date(),
  };
  return db
    .insert(connection)
    .values({ ...saved, providerId, id: crypto.randomUUID(), email, userId, createdAt: new Date() })
    .onConflictDoUpdate({
      target: [connection.email, connection.userId],
      set: saved,
      setWhere: eq(connection.providerId, providerId),
    })
    .returning({ id: connection.id });
};

/** Better Auth's copy of a token, readable; one that can't be read matches nothing. */
const readable = (stored: string | null) =>
  stored ? symmetricDecrypt({ key: env.BETTER_AUTH_SECRET, data: stored }).catch(() => null) : null;

/**
 * Ends the login of a mailbox whose row is gone: the auth library's copy of it goes, and the
 * provider is told to revoke it, unless another mailbox here, anyone's, still signs in with the
 * same address: a provider revokes a person's whole grant, not one token. For a provider without
 * its own login, nothing. Never throws: the mailbox is already removed.
 */
export const endLogin = async (mailbox: typeof connection.$inferSelect) => {
  const oauthDriver = findMailProvider(mailbox.providerId)?.oauthDriver;
  if (!oauthDriver) return;
  try {
    const login = mailbox.accessToken && mailbox.refreshToken ? await tokenAuth(mailbox) : null;
    const sharesGrant = await withDb(async (db) => {
      const mine = and(
        eq(account.userId, mailbox.userId),
        eq(account.providerId, mailbox.providerId),
      );
      const others = await db.query.connection.findFirst({
        where: and(
          eq(connection.userId, mailbox.userId),
          eq(connection.providerId, mailbox.providerId),
        ),
      });
      // shortcut: the copy doesn't name its address, so beside another mailbox of the provider it is
      // found by its token; one already disconnected keeps its copy until the last mailbox goes.
      for (const copy of await db.select().from(account).where(mine))
        if (!others || (login && (await readable(copy.refreshToken)) === login.refreshToken))
          await db.delete(account).where(eq(account.id, copy.id));
      return !!(await db.query.connection.findFirst({
        columns: { id: true },
        where: eq(connection.email, mailbox.email),
      }));
    });
    if (login && !sharesGrant && !(await oauthDriver(login).revokeToken(login.refreshToken)))
      logError('login revocation', new Error('Not revoked'), undefined, {
        id: mailbox.id,
        level: 'warn',
      });
  } catch (error) {
    logError('login removal', error, undefined, { id: mailbox.id });
  }
};
