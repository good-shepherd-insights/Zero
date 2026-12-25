import type { MailProviderId } from '../mail-providers/ids';
import { disconnectedTokens } from '../connection-status';
import { openToken } from '../crypto/stored-tokens';
import type { gmail_v1 } from '@googleapis/gmail';
import { connection } from '../../db/schema';
import type { ManagerConfig } from './types';
import { withDb } from '../server-utils';
import { logError } from '../log-error';
import { and, eq } from 'drizzle-orm';

import { toByteArray } from 'base64-js';
export const FatalErrors = ['invalid_grant'];

/**
 * The provider refused this login: its mailbox is marked for reconnect, and nothing else is. A
 * login with no mailbox yet marks none, nor does an old one after its mailbox got a new login.
 * Never throws: the caller is already reporting the refusal. True when it was marked.
 */
export const markNeedsReconnect = async (
  providerId: MailProviderId,
  { userId, email, refreshToken }: ManagerConfig['auth'],
) => {
  try {
    return await withDb(async (db) => {
      const mailbox = await db.query.connection.findFirst({
        where: and(
          eq(connection.userId, userId),
          eq(connection.email, email),
          eq(connection.providerId, providerId),
        ),
      });
      const stored = mailbox?.refreshToken;
      if (!stored || (await openToken(stored, mailbox)) !== refreshToken) return false;
      const marked = await db
        .update(connection)
        .set({ ...disconnectedTokens, updatedAt: new Date() })
        .where(and(eq(connection.id, mailbox.id), eq(connection.refreshToken, stored)))
        .returning({ id: connection.id });
      return marked.length > 0;
    });
  } catch (error) {
    logError('reconnect mark', error);
    return false;
  }
};

export const fromBase64Url = (str: string) => str.replace(/-/g, '+').replace(/_/g, '/');

export const fromBinary = (str: string) =>
  new TextDecoder().decode(toByteArray(str.replace(/-/g, '+').replace(/_/g, '/')));

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const findHtmlBody = (parts: any[]): string => {
  for (const part of parts) {
    if (part.mimeType === 'text/html' && part.body?.data) {
      return part.body.data;
    }
    if (part.parts) {
      const found = findHtmlBody(part.parts);
      if (found) return found;
    }
  }
  console.log('⚠️ Driver: No HTML content found in message parts');
  return '';
};

export { logDriverFailure, StandardizedError } from './errors';

/**
 * Retrieves the original sender address for a forwarded email from SimpleLogin
 * from the headers of a Gmail email. Header: `X-SimpleLogin-Original-From`
 */
export function getSimpleLoginSender(payload: gmail_v1.Schema$Message['payload']) {
  return payload?.headers?.find((h) => h.name === 'X-SimpleLogin-Original-From')?.value || null;
}
