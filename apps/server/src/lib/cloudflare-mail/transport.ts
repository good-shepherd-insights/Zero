import { MailSendError, type MailTransport } from '../driver/types';
import { EmailMessage } from 'cloudflare:email';
import { scrub } from '../log-error';

/**
 * Sends through a Cloudflare Email Sending `send_email` binding (the shared account).
 * Raw MIME keeps our Message-ID and threading headers intact; the raw API takes one
 * envelope recipient, so each recipient gets its own submission of the same message.
 * Cloudflare assigns its own Message-ID to each submission; they are returned so the
 * sender's copy can match replies.
 */
export const cloudflareEmailTransport = (env: { SEND_EMAIL?: SendEmail }): MailTransport => ({
  async send({ from, recipients, raw }) {
    if (!env.SEND_EMAIL) throw new MailSendError('Email sending is not configured', 'E_NOT_CONFIGURED', 0);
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
          // The domain only: this message is logged.
          `Sending to an address at ${recipient.split('@').pop()} failed: ${scrub(error instanceof Error ? error.message : String(error))}`,
          code,
          sent,
          messageIds,
        );
      }
    }
    return { messageIds };
  },
});
