import { parseRawMessage } from '../imap/message';
import { bounceNotice } from './bounce-notice';
import { describe, expect, it } from 'vitest';

const bounce = {
  eventId: 'ev1',
  messageId: '<sent1@biz.test>',
  sender: 'me@biz.test',
  recipient: 'gone@else.test',
  subject: 'Quote',
  type: 'hard',
  reason: '550 5.1.1 User unknown',
  at: '2026-12-14T23:34:43Z',
};
const read = (overrides: Partial<typeof bounce> = {}) =>
  parseRawMessage(bounceNotice({ ...bounce, ...overrides }));

describe('bounceNotice', () => {
  it('says who did not get which email, in reply to it', async () => {
    const notice = await read();
    expect(notice.subject).toBe("Couldn't be delivered: Quote");
    expect(notice.from?.address).toBe('mailer-daemon@biz.test');
    expect(notice.to?.[0]?.address).toBe('me@biz.test');
    expect(notice.inReplyTo).toBe('<sent1@biz.test>');
    expect(notice.date).toBe('2026-12-14T23:34:43.000Z');
    expect(notice.text?.trim()).toBe(
      [
        'Your email "Quote" couldn\'t be delivered to gone@else.test.',
        'Check the address for typos, or ask them for another one.',
        'The other mail server said: 550 5.1.1 User unknown',
      ].join('\n\n'),
    );
  });

  it('suggests trying later when their server only kept putting it off', async () => {
    const { text } = await read({ type: 'soft' });
    expect(text).toContain('Their mail server kept turning it away. Try again later.');
    expect(text).not.toContain('typos');
  });

  it('is the same message for the same event, and another for another recipient', () => {
    const same = (overrides = {}) =>
      new TextDecoder().decode(bounceNotice({ ...bounce, ...overrides }));
    expect(same()).toBe(same());
    const id = (raw: string) => /^Message-ID: (.*)$/m.exec(raw)![1];
    expect(id(same({ eventId: undefined }))).toBe(id(same({ eventId: undefined })));
    expect(id(same({ eventId: undefined }))).not.toBe(
      id(same({ eventId: undefined, recipient: 'other@else.test' })),
    );
  });

  it("keeps the other server's text and the subject plain, on one line and short", async () => {
    const hostile = `x\r\nBcc: spy@evil.test\r\n\r\n<script>alert(1)</script>${'y'.repeat(10_000)}`;
    const notice = await read({
      reason: hostile,
      subject: hostile,
      messageId: 'a b\r\nBcc: spy@evil.test',
    });
    expect(notice.html).toBeUndefined();
    expect(notice.bcc).toBeUndefined();
    expect(notice.attachments).toEqual([]);
    expect(notice.text!.length).toBeLessThan(900);
    expect(notice.subject).toMatch(/^Couldn't be delivered: x Bcc: spy@evil\.test <script>/);
  });

  it('reads a subject the event carries in encoded form, and does without one', async () => {
    const encoded = await read({ subject: '=?utf-8?B?SsO8cmdlbg==?=' });
    expect(encoded.subject).toBe("Couldn't be delivered: Jürgen");
    const none = await read({ subject: undefined, reason: undefined, messageId: undefined });
    expect(none.subject).toBe("Couldn't be delivered");
    expect(none.text).toContain("Your email couldn't be delivered to gone@else.test.");
    expect(none.text).not.toContain('server said');
    expect(none.inReplyTo).toBeUndefined();
  });
});
