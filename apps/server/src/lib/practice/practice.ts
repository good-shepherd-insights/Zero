/**
 * Sample mail filed into a mailbox opened before its domain is live, so the user can try the
 * inbox, summaries and AI replies while they wait. Each message is "from" the mailbox's own
 * address: a reply to one is delivered back to it and never leaves. Copy lives in practice.json.
 */
import { createMimeMessage } from 'mimetext';
import config from './practice.json';
import { z } from 'zod';

export const practiceConfig = z
  .object({
    /** The tag on every practice thread, so it can be found and cleared. */
    label: z.string().min(1),
    /** `{business}` in a body becomes the business name, or "you" without one. */
    messages: z.array(
      z.object({
        id: z.string().regex(/^[a-z0-9-]+$/),
        from: z.string(),
        subject: z.string(),
        body: z.string(),
      }),
    ),
  })
  .parse(config);

export const practiceMessages = (mailbox: {
  connectionId: string;
  address: string;
  business?: string;
}) =>
  practiceConfig.messages.map((message) => {
    const mime = createMimeMessage();
    mime.setSender({ name: message.from, addr: mailbox.address });
    mime.setTo(mailbox.address);
    mime.setSubject(message.subject);
    // Fixed id: filing twice (a retried open) keeps one copy.
    mime.setHeader(
      'Message-ID',
      `<practice.${message.id}.${mailbox.connectionId}@${mailbox.address.split('@')[1]}>`,
    );
    mime.addMessage({
      contentType: 'text/plain',
      data: message.body.replaceAll('{business}', mailbox.business || 'you'),
    });
    return new TextEncoder().encode(mime.asRaw());
  });
