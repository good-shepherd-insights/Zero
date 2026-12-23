import { buildDraftMime, buildOutgoingMime, senderOf, toMessageIdList } from './outgoing-mime';
import { describe, expect, it } from 'vitest';

describe('outgoing MIME', () => {
  it('keeps a sender name from breaking out of the From header', async () => {
    expect(senderOf('Ann "Lee"\\ <x@evil.test>\r\nBcc: y@evil.test', 'me@x.com')).toBe(
      '"Ann Lee x@evil.test Bcc: y@evil.test" <me@x.com>',
    );
    expect(senderOf('Zoë 李', 'me@x.com')).toBe('"Zoë 李" <me@x.com>');
    expect(senderOf(' "\n" ', 'me@x.com')).toBe('me@x.com');
    expect(senderOf(null, 'me@x.com')).toBe('me@x.com');
    // Text that runs backwards or can't be seen goes; emoji keep the joiners that make them.
    expect(senderOf('Ann\u202egnp.exe\u200b', 'me@x.com')).toBe('"Ann gnp.exe" <me@x.com>');
    for (const unseen of ['\u200d\u200d', '\u3164', '\u2800', '\u2066\u2069'])
      expect(senderOf(unseen, 'me@x.com')).toBe('me@x.com');
    expect(senderOf('👩‍💻 Zoë 🏴󠁧󠁢󠁥󠁮󠁧󠁿', 'me@x.com')).toBe('"👩‍💻 Zoë 🏴󠁧󠁢󠁥󠁮󠁧󠁿" <me@x.com>');
    const { raw } = await buildOutgoingMime(
      {
        to: [{ email: 'a@x.com' }],
        subject: 'Hi',
        message: '<p>x</p>',
        attachments: [],
        headers: {},
      },
      { defaultFrom: senderOf('Zoë\r\nLee', 'me@x.com') },
    );
    const from = /^From: =\?utf-8\?B\?(.+)\?= <me@x\.com>\r?$/m.exec(raw)![1]!;
    expect(Buffer.from(from, 'base64').toString()).toBe('Zoë Lee');
  });

  it('says an email it cannot write was not sent', async () => {
    const mail = { subject: 'Hi', message: '<p>x</p>', attachments: [], headers: {} };
    await expect(
      buildOutgoingMime(
        { ...mail, to: [], bcc: [{ email: 'b@x.com' }] },
        { defaultFrom: 'me@x.com' },
      ),
    ).rejects.toMatchObject({ message: 'Recipient address required', fate: { is: 'notSent' } });
  });

  it('collects envelope recipients and honours a fixed Message-ID', async () => {
    const { raw, recipients } = await buildOutgoingMime(
      {
        to: [{ email: 'Alice <a@x.com>' }, { email: 'a@x.com' }],
        cc: [{ email: 'c@x.com' }, { email: 'A@X.com' }],
        bcc: [{ email: 'b@x.com' }, { email: 'C@x.com' }],
        subject: 'Hi',
        message: '<p>Hello</p>',
        attachments: [],
        headers: { References: 'r1@x r2@x' },
      },
      { defaultFrom: 'me@x.com', messageId: '<fixed@x.com>' },
    );
    // Once each, ignoring case, as first spelled.
    expect(recipients).toEqual(['a@x.com', 'c@x.com', 'b@x.com']);
    expect(raw).toMatch(/^Message-ID: <fixed@x\.com>/m);
    expect(raw).toMatch(/^References: <r1@x> <r2@x>/m);
    expect(raw).toMatch(/^From: <?me@x\.com>?/m);
  });

  it('builds drafts without recipients', async () => {
    const raw = await buildDraftMime(
      { to: '', subject: 'Draft', message: '<p>x</p>', id: null, threadId: null, fromEmail: null },
      { from: 'me@x.com', messageId: '<d@x.com>' },
    );
    expect(raw).toMatch(/^Subject: /m);
    expect(raw).toMatch(/^Message-ID: <d@x\.com>/m);
    expect(raw).not.toMatch(/^To:/m);
  });

  it('normalizes message id lists', () => {
    expect(toMessageIdList('a@b  <c@d>')).toBe('<a@b> <c@d>');
  });
});
