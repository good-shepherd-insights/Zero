import { cloudflareEmailTransport } from '../cloudflare-mail/transport';
import { MailConnectionError } from '../mail-transport/socket';
import { GmailQuotaDeferredError } from '../gmail-quota-error';
import { describe, expect, it, vi } from 'vitest';
import { SmtpError } from '../smtp/client';
import { graphFate } from './microsoft';
import { MailSendError } from './types';
import { judged } from './send-fate';
import { gmailFate } from './google';
import { smtpFate } from './imap';

vi.mock('cloudflare:sockets', () => ({ connect: vi.fn() }));
vi.mock('cloudflare:email', () => ({
  EmailMessage: class {
    constructor(
      readonly from: string,
      readonly to: string,
    ) {}
  },
}));
vi.mock('./utils', async () => ({ ...(await import('./errors')), FatalErrors: ['invalid_grant'] }));
vi.mock('../../env', () => ({ env: {} }));

const status = (code: number) => Object.assign(new Error('no'), { code, statusCode: code });
const smtp = (code: number) => new SmtpError('DATA', { code, lines: [] });

describe('what a failed send did with the email', () => {
  it.each([
    ['Gmail refuses', gmailFate, status(400), { is: 'notSent' }],
    ['Gmail is over its rate', gmailFate, status(429), { is: 'retryAt', at: 0 }],
    ['Gmail is down', gmailFate, status(503), { is: 'maybeSent' }],
    ['Gmail wants a new login', gmailFate, status(401), { is: 'notSent', reason: 'reconnect' }],
    [
      'our Gmail quota',
      gmailFate,
      new GmailQuotaDeferredError(5, 'mailbox'),
      { is: 'retryAt', at: 5 },
    ],
    ['Outlook refuses', graphFate, status(403), { is: 'notSent' }],
    [
      'Outlook wants a new login',
      graphFate,
      new Error('token: invalid_grant'),
      { is: 'notSent', reason: 'reconnect' },
    ],
    ['Outlook loses the message', graphFate, status(404), { is: 'maybeSent' }],
    ['Outlook times out', graphFate, status(504), { is: 'maybeSent' }],
    ['SMTP refuses', smtpFate, smtp(554), { is: 'notSent' }],
    ['SMTP is busy', smtpFate, smtp(451), { is: 'retryAt', at: 0 }],
    ['SMTP hangs up', smtpFate, new MailConnectionError('x', 'closed'), { is: 'maybeSent' }],
    ['anything else', gmailFate, new Error('fetch failed'), { is: 'maybeSent' }],
  ])('%s', (_, judge, error, fate) => {
    expect(judge(error)).toEqual(fate);
  });

  it('keeps the message and code the failure came with', async () => {
    const error = await judged(Promise.reject(status(400)), gmailFate).catch((e) => e);
    expect(error).toBeInstanceOf(MailSendError);
    expect(error).toMatchObject({ message: 'no', code: '400', fate: { is: 'notSent' } });
    // Its words are for the log unless the driver says otherwise.
    expect(error.refusal).toEqual({ notSent: 'providerRefused' });
  });
});

describe('Cloudflare Email Sending', () => {
  const send = (failing: string, error: unknown) =>
    cloudflareEmailTransport({
      SEND_EMAIL: {
        send: async ({ to }: { to: string }) => {
          if (to === failing) throw error;
          return { messageId: `id-${to}` };
        },
      } as unknown as SendEmail,
    })
      .send({ from: 'me@x.test', recipients: ['a@x.test', 'b@x.test'], raw: '' })
      .catch((e) => e.fate);
  const coded = (code: string) => Object.assign(new Error('no'), { code });

  it('is sure nothing went only when the email was refused', async () => {
    expect(await send('a@x.test', coded('E_RECIPIENT_SUPPRESSED'))).toEqual({ is: 'notSent' });
    expect(await send('a@x.test', coded('E_RATE_LIMIT_EXCEEDED'))).toEqual({
      is: 'retryAt',
      at: 0,
    });
    expect(await send('a@x.test', new Error('Network connection lost'))).toEqual({
      is: 'maybeSent',
    });
    expect(await send('a@x.test', coded('E_INTERNAL_SERVER_ERROR'))).toEqual({ is: 'maybeSent' });
  });

  it('says who got it before it failed, and whether the rest may have', async () => {
    const partly = { is: 'partly', reached: ['a@x.test'] };
    expect(await send('b@x.test', coded('E_CONTENT_TOO_LARGE'))).toEqual({
      ...partly,
      rest: 'notSent',
    });
    expect(await send('b@x.test', new Error('lost'))).toEqual({ ...partly, rest: 'maybeSent' });
  });
});
