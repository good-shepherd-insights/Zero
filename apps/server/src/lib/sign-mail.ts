import { MailSendError, NOT_SENT, TRY_AGAIN, type SendFate } from './driver/types';
import { signatureBlocks, signatureFor } from './signature';
import { cleanMailHtml } from './sanitize-tip-tap-html';
import { connection, userSettings } from '../db/schema';
import type { IOutgoingMessage } from '../types';
import { organizationSignatures } from './teams';
import { cleanQuotedMail } from './quoted-mail';
import { withFreshDb } from './server-utils';
import { readUserSettings } from './schemas';
import { signedPart } from './signed-part';
import { logError } from './log-error';
import { eq } from 'drizzle-orm';

/** What the failures below say: an error keeps its message, not its class, out of a mailbox. */
export const SIGNATURES_UNAVAILABLE = 'Could not load the signatures';
export const SIGNING_FAILED = 'Could not add the signatures';

/** Nobody got the email: without the organization's signature it must not go. */
const unsignable = (message: string, fate: SendFate) => (error: unknown) => {
  if (error instanceof MailSendError) throw error;
  logError('Signing mail', error);
  throw new MailSendError(message, 'E_SIGNATURE', fate, [], { cause: error });
};

/**
 * The email as it leaves `connectionId`, with its signatures under the message. Called where the
 * mailbox hands mail to its provider and nowhere else, so whoever sends (a person, the assistant,
 * the outbox) an email is signed once, and a draft never holds a signature.
 */
export const signed = (connectionId: string, mail: IOutgoingMessage) =>
  sign(connectionId, mail).catch(unsignable(SIGNING_FAILED, NOT_SENT));

const sign = async (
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
  ).catch(unsignable(SIGNATURES_UNAVAILABLE, TRY_AGAIN));
  const { settings, badFields } = readUserSettings(row?.settings);
  const unread = badFields.filter((field) => field.startsWith('signature'));
  if (unread.length) logError('Saved signatures', new Error(`Unreadable: ${unread.join(', ')}`));
  const own = signatureFor(settings, {
    connectionId,
    reply: !!(mail.threadId || mail.isForward),
    signatureId,
  });
  return {
    ...mail,
    // Cleaned on its own first: a tag left open in it would take in the signatures.
    message:
      cleanMailHtml(mail.message) + signedPart(signatureBlocks(own?.html, organization?.html)),
    originalMessage: mail.originalMessage && cleanQuotedMail(mail.originalMessage),
    unsigned: mail.message,
  };
};
