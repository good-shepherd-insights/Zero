import { MailSendError, NOT_SENT, type MailManager } from '../driver/types';
import type { IOutgoingMessage, Sender } from '../../types';
import { fateOf, notStarted } from '../driver/send-fate';
import { addressOf } from '../driver/outgoing-mime';
import type { CopyPass } from './connected';
import { createHash } from 'node:crypto';
import type { SendTry } from '../outbox';
import type { CopyTerms } from './terms';
import { logError } from '../log-error';

/** Everyone an email goes to who doesn't have it yet, by bare address in lower case. */
const peopleOf = ({ to, cc = [], bcc = [], skip = [] }: IOutgoingMessage) => {
  const people = new Map<string, Sender>();
  for (const person of [...to, ...cc, ...bcc]) {
    const address = addressOf(person.email).toLowerCase();
    if (address && !skip.includes(address) && !people.has(address)) people.set(address, person);
  }
  return people;
};

/**
 * Whether an email is over its provider's `largestEmailMB`: its files and text before encoding. A
 * picture in the text counts as the text it is.
 */
export const tooLarge = (
  {
    message,
    originalMessage,
    attachments,
  }: Pick<IOutgoingMessage, 'message' | 'originalMessage' | 'attachments'>,
  largestMB: number | null,
) =>
  largestMB !== null &&
  attachments.reduce(
    (size, { base64 }) => size + Buffer.byteLength(base64, 'base64'),
    Buffer.byteLength(message) + Buffer.byteLength(originalMessage ?? ''),
  ) >
    largestMB * 1_000_000;

/**
 * Sends an email as one copy per person, addressed to them alone, with what `termsFor` says each
 * must carry; who has no terms gets none. `held` hears of each copy before the next one starts, so
 * whatever stops it, a later try leaves out who has theirs. It hears of who gets none too. `pass`
 * lets each copy go, or says until when the rest must wait: an email has one time, so one person's
 * limit holds everyone after them too.
 */
export const sendCopies = async (
  driver: MailManager,
  mail: IOutgoingMessage,
  draftId: string | null,
  termsFor: (people: string[]) => Promise<Map<string, CopyTerms>>,
  largestMB: number | null,
  held?: SendTry,
  pass?: CopyPass,
) => {
  const people = peopleOf(mail);
  // It went: a draft left behind must not report a failed send.
  const dropDraft = async () => {
    if (draftId)
      await driver
        .deleteDraft(draftId)
        .catch((error: unknown) => logError('sent draft', error, undefined, { level: 'warn' }));
  };
  if (!people.size) {
    // Cut off after the last copy.
    if (mail.skip?.length) return dropDraft();
    throw new MailSendError('No recipients', 'E_VALIDATION_ERROR', NOT_SENT);
  }
  const terms = await termsFor([...people.keys()]);
  held?.leftOut([...people.keys()].filter((address) => !terms.has(address)));
  if (!terms.size) {
    // Whoever could get it already did.
    if (mail.skip?.length) return dropDraft();
    throw new MailSendError('Everyone opted out', 'E_OPTED_OUT', {
      is: 'notSent',
      reason: 'optedOut',
    });
  }
  // Copies differ only in their link, so one tells for all.
  const [copy] = terms.values();
  if (tooLarge({ ...mail, message: mail.message + copy!.footer }, largestMB))
    throw new MailSendError('Larger than its provider sends', 'E_CONTENT_TOO_LARGE', {
      is: 'notSent',
      reason: 'emailTooLarge',
    });
  await driver.checkCopies?.([...terms.keys()], mail.scheduledAt);
  const { skip: _skip, cc: _cc, bcc: _bcc, ...email } = mail;
  if (!email.fromEmail && draftId && driver.hasDraft?.(draftId) !== false)
    email.fromEmail = await driver
      .getDraft(draftId)
      .then((draft) => draft.fromEmail, notStarted('Could not read the draft'));

  const reached: string[] = [];
  let first: Awaited<ReturnType<MailManager['create']>> | undefined;
  let suppressed: unknown;
  for (const [address, { footer, headers }] of terms) {
    let giveBack: Awaited<ReturnType<CopyPass>> | undefined;
    try {
      giveBack = await pass?.(address);
      const sent = await driver.create({
        ...email,
        to: [people.get(address)!],
        message: email.message + footer,
        headers: { ...email.headers, ...headers },
        ...(held && {
          idempotencyKey: `${held.id}:${createHash('sha256').update(address).digest('hex')}`,
        }),
      });
      first ??= sent;
    } catch (error) {
      const fate = fateOf(error);
      if (fate.is !== 'maybeSent') await giveBack?.();
      if (fate.is === 'waiting')
        throw new MailSendError(Object(error).message, 'E_WAITING', { ...fate, reached });
      // The provider won't send to this person; the others still get theirs.
      if (fate.is === 'notSent' && Object(error).code === 'E_RECIPIENT_SUPPRESSED') {
        suppressed = error;
        continue;
      }
      if (!reached.length) throw error;
      throw new MailSendError(
        `Sent to ${reached.length} of ${terms.size} people, then failed. ${error instanceof Error ? error.message : ''}`,
        String(Object(error).code ?? 'E_DELIVERY_FAILED'),
        { is: 'partly', reached, rest: fate.is === 'maybeSent' ? 'maybeSent' : 'notSent' },
        [],
        { cause: error },
      );
    }
    reached.push(address);
    held?.reached(address);
  }
  if (!reached.length) throw suppressed;
  await dropDraft();
  return first;
};
