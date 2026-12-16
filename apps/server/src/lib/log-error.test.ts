import { describe, expect, it, vi } from 'vitest';
import { logError, scrub } from './log-error';

describe('scrub', () => {
  it('hides addresses and secrets', () => {
    expect(scrub('to a.b+x@mail.example.com (Ann <ann@x.org>), a%40b.com')).toBe(
      'to [email] (Ann <[email]>), [email]',
    );
    expect(scrub('auth: bearer abc.def basic dXNlcjpwYXNz')).toBe('auth: [token] [token]');
    expect(scrub('GET /cb?token=short&x=1')).toBe('GET /cb?token=[token]&x=1');
    expect(scrub('jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.c2lnbmF0dXJlLWJ5dGVzLWhlcmU')).toBe(
      'jwt [token]',
    );
    expect(scrub('key zz0123456789abcdef0123456789abcdefzz/+=')).toBe('key [token]');
    expect(scrub('{"token":"abcd1234efgh", "apiKey": "x1", "code": 500} Bearer: abc123 to bob@localhost')).toBe(
      '{"token":"[token]", "apiKey": "[token]", "code": 500} [token] to [email]',
    );
    expect(scrub('keys sk_live_1234567890abcdef re_12345678901234567890 AIzaSyA1234567890abcdefgh')).toBe(
      'keys [token] [token] [token]',
    );
  });

  it('hides URL tokens, signatures and addresses', () => {
    expect(
      scrub(
        'https://app.example.com/cb?token=t1&code=c2&api_key=k3&X-Amz-Signature=ab12&sig=s4&X-Amz-Credential=AKIA1&page=2&to=ann%40x.org',
      ),
    ).toBe(
      'https://app.example.com/cb?token=[token]&code=[token]&api_key=[token]&X-Amz-Signature=[token]&sig=[token]&X-Amz-Credential=[token]&page=2&to=[email]',
    );
  });

  it('hides SRS bounce addresses whole', () => {
    expect(
      scrub(
        'from SRS0=HHH=TT=example.com=alice@fwd.com and to=srs1+hh=orig.com==hh=tt=example.com=bob%40fwd.org',
      ),
    ).toBe('from [email] and to=[email]');
  });

  it('keeps ids and plain text', () => {
    expect(scrub('reconnecting_to_server_after_timeout skipping_message_without_body')).toBe(
      'reconnecting_to_server_after_timeout skipping_message_without_body',
    );
    expect(scrub('error code: 500, status code: ECONNRESET')).toBe('error code: 500, status code: ECONNRESET');
    expect(scrub('re_authenticate_session_now EYJ.not.jwt')).toBe('re_authenticate_session_now EYJ.not.jwt');
    expect(scrub('connection 66327344-3e35-4b17-859e-a681a316b075 failed')).toBe(
      'connection 66327344-3e35-4b17-859e-a681a316b075 failed',
    );
    expect(scrub('Daily sending limit reached')).toBe('Daily sending limit reached');
  });
});

describe('logError', () => {
  it('scrubs the message and the path', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    logError('client-error', new Error('send to bob@x.org failed'), undefined, {
      path: '/mail?token=abc&to=bob@x.org',
      release: 'v1.2.3',
    });
    expect(spy).toHaveBeenCalledWith(
      'Error in client-error handler',
      expect.objectContaining({
        message: 'send to [email] failed',
        path: '/mail?token=[token]&to=[email]',
        release: 'v1.2.3',
      }),
    );
    spy.mockRestore();
  });

  it('logs at warn level when asked', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    logError('usage notice', 'failed for ann@x.org', undefined, { level: 'warn' });
    expect(warn).toHaveBeenCalledWith(
      'Error in usage notice handler',
      expect.objectContaining({ message: 'failed for [email]' }),
    );
    expect(error).not.toHaveBeenCalled();
    warn.mockRestore();
    error.mockRestore();
  });
});
