/**
 * The email that tells a sender one of theirs couldn't be delivered. It is filed in their mailbox
 * like inbound mail, never sent, so it can't bounce itself. Plain text only: the subject and the
 * other server's words are strangers' text.
 */
import { decodeEncodedWords, normalizeMessageId, stableId } from '../imap/imap-store';
import { createMimeMessage } from 'mimetext';

export interface Bounce {
  /** What it is known by: the same for the same event. */
  id: string;
  /** The id the email was sent under, which its Sent copy has. */
  messageId?: string;
  /** The address it was sent from. */
  sender: string;
  recipient?: string;
  subject?: string;
  /** `soft` when their server put it off until the tries ran out. */
  type?: string;
  /** What the other mail server answered. */
  reason?: string;
  /** When it bounced (ISO 8601). */
  at?: string;
}

const oneLine = (text = '', max: number) =>
  [...text.replace(/[\p{C}\s]+/gu, ' ').trim()].slice(0, max).join('');

export const bounceNotice = (bounce: Bounce): Uint8Array => {
  const { id, messageId, sender, type, at } = bounce;
  const recipient = oneLine(bounce.recipient, 320) || 'one of its recipients';
  const subject = oneLine(decodeEncodedWords(bounce.subject ?? ''), 200);
  const reason = oneLine(bounce.reason, 300);
  const domain = sender.split('@')[1];
  const msg = createMimeMessage();
  msg.setSender({ name: 'Mail delivery', addr: `mailer-daemon@${domain}` });
  msg.setTo(sender);
  msg.setSubject(subject ? `Couldn't be delivered: ${subject}` : "Couldn't be delivered");
  // The same bytes for the same event: one delivered twice is filed once.
  const key = stableId('bounce.', id);
  msg.setHeader('Message-ID', `<${key}@${domain}>`);
  if (at && !Number.isNaN(Date.parse(at))) msg.setHeader('Date', new Date(at).toUTCString());
  const bounced = normalizeMessageId(messageId);
  if (bounced) msg.setHeader('In-Reply-To', `<${bounced}>`);
  msg.setHeader('Auto-Submitted', 'auto-replied');
  msg.addMessage({
    contentType: 'text/plain',
    data: [
      `Your email ${subject && `"${subject}" `}couldn't be delivered to ${recipient}.`,
      type === 'soft'
        ? 'Their mail server kept turning it away. Try again later.'
        : 'Check the address for typos, or ask them for another one.',
      ...(reason ? [`The other mail server said: ${reason}`] : []),
    ].join('\n\n'),
  });
  return new TextEncoder().encode(msg.asRaw());
};
