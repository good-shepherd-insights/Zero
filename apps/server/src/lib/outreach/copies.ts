import { MailSendError, NOT_SENT, TRY_AGAIN, type MailManager } from '../driver/types';
import type { IOutgoingMessage, Sender } from '../../types';
import { addressOf } from '../driver/outgoing-mime';
import { fateOf } from '../driver/send-fate';
import { createHash } from 'node:crypto';
import type { SendTry } from '../outbox';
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
 * Sends an email as one copy per person, addressed to them alone. `held` hears of each copy before
 * the next one starts, so whatever stops it, a later try leaves out who has theirs.
 */
export const sendCopies = async (
  driver: MailManager,
  mail: IOutgoingMessage,
  draftId: string | null,
  held?: SendTry,
) => {
  const people = peopleOf(mail);
  if (!people.size) {
    // Cut off after the last copy.
    if (mail.skip?.length) return;
    throw new MailSendError('No recipients', 'E_VALIDATION_ERROR', NOT_SENT);
  }
  await driver.checkCopies?.([...people.keys()], mail.scheduledAt);
  const { skip: _skip, cc: _cc, bcc: _bcc, ...email } = mail;
  if (!email.fromEmail && draftId && driver.hasDraft?.(draftId) !== false)
    email.fromEmail = await driver.getDraft(draftId).then(
      (draft) => draft.fromEmail,
      (cause: unknown) => {
        throw new MailSendError('Could not read the draft', 'E_NOT_STARTED', TRY_AGAIN, [], {
          reason: 'unexpected',
          cause,
        });
      },
    );

  const reached: string[] = [];
  let first: Awaited<ReturnType<MailManager['create']>> | undefined;
  let suppressed: unknown;
  for (const [address, person] of people) {
    try {
      const sent = await driver.create({
        ...email,
        to: [person],
        ...(held && {
          idempotencyKey: `${held.id}:${createHash('sha256').update(address).digest('hex')}`,
        }),
      });
      first ??= sent;
    } catch (error) {
      const fate = fateOf(error);
      // The provider won't send to this person; the others still get theirs.
      if (fate.is === 'notSent' && Object(error).code === 'E_RECIPIENT_SUPPRESSED') {
        suppressed = error;
        continue;
      }
      if (!reached.length) throw error;
      throw new MailSendError(
        `Sent to ${reached.length} of ${people.size} people, then failed. ${error instanceof Error ? error.message : ''}`,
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
  // It went: a draft left behind must not report a failed send.
  if (draftId)
    await driver
      .deleteDraft(draftId)
      .catch((error: unknown) => logError('sent draft', error, undefined, { level: 'warn' }));
  return first;
};
