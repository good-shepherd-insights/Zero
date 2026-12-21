/**
 * The OAuth tokens in a connection row, encrypted in place: `enc:<key version>:<iv>:<ciphertext>`.
 * Anything without the prefix (a token stored before this, or a provider's marker) reads as it is.
 */
import { HOSTED_TOKEN_MARKER, IMAP_TOKEN_MARKER } from '../connection-status';
import { and, eq, notInArray, notLike, sql } from 'drizzle-orm';
import { symmetricEncrypt } from 'better-auth/crypto';
import { account, connection } from '../../db/schema';
import { CredentialCipher } from './credentials';
import type { DB } from '../../db';
import { env } from '../../env';

/** Whose token it is: a value copied to another row doesn't decrypt. */
type Owner = { userId: string; email: string };
const aad = (owner: Owner) => JSON.stringify([owner.userId, owner.email]);
const cipher = () => new CredentialCipher(env.CREDENTIALS_ENCRYPTION_KEYS);

/** Throws without CREDENTIALS_ENCRYPTION_KEYS: a token is never stored readable. */
export const sealToken = async (token: string, owner: Owner) => {
  const { keyVersion, iv, ciphertext } = await cipher().encrypt(token, aad(owner));
  return `enc:${keyVersion}:${iv}:${ciphertext}`;
};

export const openToken = async (stored: string, owner: Owner) => {
  if (!stored.startsWith('enc:')) return stored;
  const [, keyVersion, iv, ciphertext] = stored.split(':');
  return cipher().decrypt(
    { keyVersion: Number(keyVersion), iv: iv!, ciphertext: ciphertext! },
    aad(owner),
  );
};

/** What providers without OAuth tokens store in their place. */
const MARKERS = [IMAP_TOKEN_MARKER, HOSTED_TOKEN_MARKER];

/**
 * Encrypts tokens stored readable before this existed, in the connections and in Better Auth's
 * copy of the sign-in; returns how many. Each write names the value it read, so a reconnect at
 * the same moment wins. Once all are encrypted it finds nothing.
 */
export const sealStoredTokens = async (db: DB) => {
  let found = 0;
  for (const field of ['accessToken', 'refreshToken'] as const) {
    const token = connection[field];
    const { id, userId, email } = connection;
    const rows = await db
      .select({ id, userId, email, token })
      .from(connection)
      .where(and(notLike(token, 'enc:%'), notInArray(token, MARKERS)));
    for (const row of rows)
      await db
        .update(connection)
        .set({ [field]: await sealToken(row.token!, row) })
        .where(and(eq(id, row.id), eq(token, row.token!)));

    const copy = account[field];
    const copies = await db
      .select({ id: account.id, token: copy })
      .from(account)
      // What Better Auth itself reads as encrypted (oauth2/utils isLikelyEncrypted).
      .where(sql`${copy} !~ '^([$]ba[$]|[0-9a-fA-F]+$)'`);
    for (const row of copies)
      await db
        .update(account)
        .set({ [field]: await symmetricEncrypt({ key: env.BETTER_AUTH_SECRET, data: row.token! }) })
        .where(and(eq(account.id, row.id), eq(copy, row.token!)));
    found += rows.length + copies.length;
  }
  return found;
};
