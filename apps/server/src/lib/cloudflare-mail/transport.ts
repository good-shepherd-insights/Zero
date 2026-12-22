import {
  MailSendError,
  NOT_SENT,
  TRY_AGAIN,
  type MailTransport,
  type SendFate,
} from '../driver/types';
import { EmailMessage } from 'cloudflare:email';
import { scrub } from '../log-error';

/**
 * The codes Email Sending refuses an email with, before it goes (developers.cloudflare.com/
 * email-service/api/send-emails/workers-api). Any other failure leaves it unclear.
 */
const REFUSED = new Set([
  'E_VALIDATION_ERROR',
  'E_FIELD_MISSING',
  'E_TOO_MANY_RECIPIENTS',
  'E_TOO_MANY_ATTACHMENTS',
  'E_SENDER_NOT_VERIFIED',
  'E_SENDER_DOMAIN_NOT_AVAILABLE',
  'E_SENDER_DOMAIN_NOT_CONFIGURED',
  'E_RECIPIENT_NOT_ALLOWED',
  'E_RECIPIENT_PLAN_RESTRICTED',
  'E_RECIPIENT_SUPPRESSED',
  'E_ACCOUNT_SUSPENDED',
  'E_CONTENT_TOO_LARGE',
  'E_DAILY_LIMIT_EXCEEDED',
  'E_HEADER_NOT_ALLOWED',
  'E_HEADER_USE_API_FIELD',
  'E_HEADER_VALUE_INVALID',
  'E_HEADER_VALUE_TOO_LONG',
  'E_HEADER_NAME_INVALID',
  'E_HEADERS_TOO_LARGE',
  'E_HEADERS_TOO_MANY',
]);
const LATER = new Set(['E_RATE_LIMIT_EXCEEDED', 'E_EMAIL_SENDING_NOT_READY']);

/** What a failure on one recipient means for the email, after `reached` got it. */
const fateOf = (code: string, reached: string[]): SendFate => {
  const known = REFUSED.has(code) || LATER.has(code);
  if (reached.length) return { is: 'partly', reached, rest: known ? 'notSent' : 'maybeSent' };
  if (LATER.has(code)) return TRY_AGAIN;
  return known ? NOT_SENT : { is: 'maybeSent' };
};

/**
 * Sends through a Cloudflare Email Sending `send_email` binding (the shared account).
 * Raw MIME keeps our Message-ID and threading headers intact; the raw API takes one
 * envelope recipient, so each recipient gets its own submission of the same message.
 * Cloudflare assigns its own Message-ID to each submission; they are returned so the
 * sender's copy can match replies.
 */
export const cloudflareEmailTransport = (env: { SEND_EMAIL?: SendEmail }): MailTransport => ({
  async send({ from, recipients, raw }) {
    if (!env.SEND_EMAIL)
      throw new MailSendError('Email sending is not configured', 'E_NOT_CONFIGURED', NOT_SENT);
    const messageIds: string[] = [];
    for (const [sent, recipient] of recipients.entries()) {
      try {
        const result = await env.SEND_EMAIL.send(new EmailMessage(from, recipient, raw));
        if (result?.messageId) messageIds.push(result.messageId);
      } catch (error) {
        const code =
          error instanceof Object && 'code' in error && typeof error.code === 'string'
            ? error.code
            : 'E_DELIVERY_FAILED';
        throw new MailSendError(
          // No recipient, not even its domain: this message is logged.
          `Sending failed: ${scrub(error instanceof Error ? error.message : String(error))}`,
          code,
          fateOf(code, recipients.slice(0, sent)),
          messageIds,
        );
      }
    }
    return { messageIds };
  },
});
