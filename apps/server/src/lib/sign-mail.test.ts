import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import type { DB } from '../db';

const pg = new PGlite();
const db = drizzle(pg) as unknown as DB;
let down = false;

vi.mock('./server-utils', () => ({
  withFreshDb: async <T>(run: (db: DB) => Promise<T>) => {
    if (down) throw new Error('database is down');
    return run(db);
  },
}));

const { cleanMailHtml, sanitizeTipTapHtml } = await import('./sanitize-tip-tap-html');
const { inviteEmail } = await import('./teams/invite-email');
const { buildOutgoingMime } = await import('./driver/outgoing-mime');
const { withoutSignatures } = await import('./signed-part');
const { signed } = await import('./sign-mail');

const mail = { to: [], subject: 'Hi', message: '<p>Hello</p>', attachments: [], headers: {} };
const count = (html: string, text: string) => html.split(text).length - 1;

beforeAll(async () => {
  await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL, signature text);
    CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL);
    CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL);
    CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL);
    CREATE TABLE mail0_user_settings (id text PRIMARY KEY, user_id text NOT NULL, settings jsonb NOT NULL);
    INSERT INTO mail0_organization VALUES ('biz', 'Acme', '<p>ACME-ORG</p>');
    INSERT INTO mail0_organization_domain VALUES ('acme.test', 'biz'), ('acme-two.test', 'biz');
    INSERT INTO mail0_member VALUES ('1', 'biz', 'bo', 'member');
    INSERT INTO mail0_connection VALUES ('work', 'bo', 'Bo@Acme.test'), ('second', 'bo', 'bo@acme-two.test'), ('personal', 'bo', 'bo@gmail.test'), ('gone', 'ex', 'ex@acme.test');`);
  await pg.query('INSERT INTO mail0_user_settings VALUES ($1, $2, $3)', [
    '1',
    'bo',
    {
      signatures: [
        { id: 'full', name: 'Full', html: '<p style="margin:0">BO-FULL</p>' },
        { id: 'short', name: 'Short', html: '<p style="margin:0">BO-SHORT</p>' },
      ],
      signaturePicks: { work: { reply: 'short' } },
    },
  ]);
});

afterAll(() => pg.close());

describe('signing mail', () => {
  it('puts the person’s signature, then the organization’s, once', async () => {
    const { message } = await signed('work', mail);
    expect(message.indexOf('BO-FULL')).toBeGreaterThan(message.indexOf('Hello'));
    expect(message.indexOf('ACME-ORG')).toBeGreaterThan(message.indexOf('BO-FULL'));
    expect(count(message, 'BO-FULL') + count(message, 'ACME-ORG')).toBe(2);
  });

  it('gives replies their pick, and the organization’s even with no signature chosen', async () => {
    const reply = await signed('work', { ...mail, threadId: 't' });
    expect(reply.message).toContain('BO-SHORT');
    expect(reply.message).toContain('ACME-ORG');
    const none = await signed('work', { ...mail, signatureId: null });
    expect(none.message).not.toContain('BO-');
    expect(none.message).toContain('ACME-ORG');
  });

  it('covers every domain of the organization, and nobody outside it', async () => {
    expect((await signed('second', mail)).message).toContain('ACME-ORG');
    expect((await signed('personal', mail)).message).not.toContain('ACME-ORG');
    expect((await signed('personal', mail)).message).toContain('BO-FULL');
    // On the organization's domain, but not a member any more.
    expect((await signed('gone', mail)).message).toBe(mail.message);
  });

  it('leaves mail the app writes itself alone', async () => {
    const invite = inviteEmail({
      to: 'a@b.test',
      name: 'Al',
      address: 'al@acme.test',
      business: 'Acme',
      inviter: 'Bo',
      link: 'https://acme.test',
      expiresAt: new Date(),
    });
    expect((await signed('work', invite)).message).toBe(invite.message);
  });

  it('does not send unsigned when the signatures cannot be loaded', async () => {
    down = true;
    await expect(signed('work', mail)).rejects.toMatchObject({
      code: 'E_SIGNATURE',
      fate: { is: 'retryAt' },
      refusal: { notSent: 'signaturesUnavailable' },
    });
    down = false;
  });

  it('keeps both signatures out of a tag the message left open, and above the quoted email', async () => {
    const quoted = '<blockquote>Al wrote: <div>earlier</div></blockquote>';
    const reply = await signed('work', {
      ...mail,
      message: '<p>Hello</p><ul><li><strong>open',
      threadId: 't',
      originalMessage: quoted,
      to: [{ email: 'al@b.test' }],
    });
    expect(reply.message).toMatch(
      /open<\/strong><\/li><\/ul><div class="mail-signed-\w+"><div style="margin-top:16px">/,
    );
    const { raw } = await buildOutgoingMime(reply, { defaultFrom: 'bo@acme.test' });
    const at = ['open', 'BO-SHORT', 'ACME-ORG', 'Al wrote'].map((text) => raw.indexOf(text));
    expect(at).toEqual([...at].sort((a, b) => a - b));
    expect(at[0]).toBeGreaterThan(0);
  });

  it('comes off an Outlook draft left signed, and nothing the person wrote does', async () => {
    const quoted = '<div class="mail-signed-0">AL-OLD</div>';
    const { message, originalMessage } = await signed('work', { ...mail, originalMessage: quoted });
    const stored = (await sanitizeTipTapHtml(message)).html + originalMessage;
    const own = withoutSignatures(stored);
    expect(own).toContain('<p>Hello</p>');
    expect(own).toContain('AL-OLD');
    expect(own).not.toMatch(/BO-FULL|ACME-ORG/);
    // Written inside it, written after it, or a signed email someone forwards.
    for (const changed of [
      stored.replace('ACME-ORG', 'ACME-ORG</p><p>P.S.'),
      stored.replace('</div></div></div>', '</div></div>P.S.</div>'),
      `<div><p>FYI</p></div>${stored}`,
      quoted,
    ])
      expect(withoutSignatures(changed)).toBe(changed);
  });

  it('calls mail it could not sign not sent, whatever went wrong', async () => {
    const broken = signed('work', { ...mail, originalMessage: 7 as never });
    await expect(broken).rejects.toMatchObject({
      fate: { is: 'notSent' },
      refusal: { notSent: 'signingFailed' },
    });
  });

  it('keeps a style sheet in the quoted email off the signatures', async () => {
    const originalMessage = '<style>div{display:none}</style><p>earlier</p>';
    const sent = await signed('work', { ...mail, originalMessage });
    expect(sent.originalMessage).toContain('.mail-quoted div {display:none}');
  });

  it('keeps web, email and phone links, and data only in images', () => {
    const links =
      '<a href="mailto:a@b.test">m</a><a href="tel:+1410">t</a><a href="https://a.test">w</a>';
    expect(cleanMailHtml(links)).toBe(links);
    expect(cleanMailHtml('<a href="data:text/html,x">d</a><a href="javascript:x">j</a>')).toBe(
      '<a>d</a><a>j</a>',
    );
    expect(cleanMailHtml('<img src="data:image/png;base64,AA" />')).toContain('data:image/png');
  });

  it('lets an image set its size and margin, nothing that moves it over the page', () => {
    const style = (value: string) => cleanMailHtml(`<img style="${value}" />`);
    expect(style('width:50%;height:auto;margin:0 4px')).toContain(
      'width:50%;height:auto;margin:0 4px',
    );
    expect(style('position:fixed;inset:0;margin:-900px;float:left')).not.toContain('style');
  });

  it('keeps its spacing and logo size through the sanitizer', async () => {
    const { html } = await sanitizeTipTapHtml(
      '<div style="margin-top:16px;color:red"><p style="margin:0">Bo</p><img src="https://a.test/l.png" height="48" style="height:48px;width:auto"></div>',
    );
    expect(html).toContain('<div style="margin-top:16px"><p style="margin:0">Bo</p>');
    expect(html).toContain('style="height:48px;width:auto"');
  });
});
