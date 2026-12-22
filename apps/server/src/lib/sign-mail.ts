import { signatureBlocks, signatureFor } from './signature';
import { cleanMailHtml } from './sanitize-tip-tap-html';
import { connection, userSettings } from '../db/schema';
import type { IOutgoingMessage } from '../types';
import { organizationSignatures } from './teams';
import { MailSendError, TRY_AGAIN } from './driver/types';
import { readUserSettings } from './schemas';
import { withFreshDb } from './server-utils';
import { logError } from './log-error';
import { eq } from 'drizzle-orm';

/** The message of the failure below: an error keeps its message, not its class, out of a mailbox. */
export const SIGNATURES_UNAVAILABLE = 'Could not load the signatures';

/**
 * The email as it leaves `connectionId`, with its signatures under the message. Called where the
 * mailbox hands mail to its provider and nowhere else, so whoever sends (a person, the assistant,
 * a schedule) an email is signed once, and a draft never holds a signature.
 */
export const signed = async (
  connectionId: string,
  { signatureId, ...mail }: IOutgoingMessage,
): Promise<IOutgoingMessage> => {
  if (signatureId === false) return mail;
  // Fresh: a signature saved, or a mailbox moved, a moment ago counts.
  const [[row], [organization]] = await withFreshDb((db) =>
    Promise.all([
      db
        .select({ settings: userSettings.settings })
        .from(connection)
        .leftJoin(userSettings, eq(userSettings.userId, connection.userId))
        .where(eq(connection.id, connectionId)),
      organizationSignatures(db, eq(connection.id, connectionId)),
    ]),
  ).catch((error: unknown) => {
    logError('Signature lookup', error);
    // Nobody got it, so it can be sent again; without the organization's signature it must not go.
    throw new MailSendError(SIGNATURES_UNAVAILABLE, 'E_SIGNATURE', TRY_AGAIN);
  });
  const { settings, badFields } = readUserSettings(row?.settings);
  const unread = badFields.filter((field) => field.startsWith('signature'));
  if (unread.length) logError('Saved signatures', new Error(`Unreadable: ${unread.join(', ')}`));
  const own = signatureFor(settings, {
    connectionId,
    reply: !!(mail.threadId || mail.isForward),
    signatureId,
  });
  // Cleaned on its own first: a tag left open in it would take in the signatures.
  const message = cleanMailHtml(mail.message) + signatureBlocks(own?.html, organization?.html);
  return { ...mail, message, unsigned: mail.message };
};
