import { describe, expect, it, vi } from 'vitest';
import { logError, scrub } from './log-error';

describe('scrub', () => {
  it('hides addresses and secrets', () => {
    expect(scrub('to a.b+x@mail.example.com (Ann <ann@x.org>), a%40b.com')).toBe(
      'to [email] (Ann <[email]>), [email]',
    );
    expect(scrub('auth: bearer abc.def basic dXNlcjpwYXNz')).toBe('auth: [token] [token]');
    expect(scrub('GET /cb?token=short&x=1')).toBe('GET /cb?token=[token]&x=1');
    expect(
      scrub(
        'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIiwibmFtZSI6IkpvaG4ifQ.c2lnbmF0dXJlLWJ5dGVzLWhlcmU',
      ),
    ).toBe('jwt [token]');
    expect(scrub('key zz0123456789abcdef0123456789abcdefzz/+=')).toBe('key [token]');
    expect(
      scrub(
        '{"token":"abcd1234efgh", "apiKey": "x1", "code": 500} Bearer: abc123 to bob@localhost',
      ),
    ).toBe('{"token":"[token]", "apiKey": "[token]", "code": 500} [token] to [email]');
    expect(
      scrub('keys sk_live_1234567890abcdef re_12345678901234567890 AIzaSyA1234567890abcdefgh'),
    ).toBe('keys [token] [token] [token]');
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

  it.each([
    // Addresses whose local part holds `=`, `&` or `+` (VERP, SRS) are hidden whole.
    ['bounces+alice=example.com@lists.org', '[email]'],
    ['alice&bob@x.com', '[email]'],
    ['first=last@x.com', '[email]'],
    ['SRS0=HHH=TT=example.com=alice@fwd.com', '[email]'],
    ['SRS1=hh=orig.com==hh=tt=example.com=bob@fwd.org', '[email]'],
    ['from srs0+hh=tt=example.com=alice%40fwd.com.', 'from [email].'],
    // IDN domains and local parts.
    ['alice@ümlaut.de', '[email]'],
    ['алиса@пример.рф', '[email]'],
    // Only the address goes: the path and the query around it stay.
    ['/mail/alice@example.com/inbox', '/mail/[email]/inbox'],
    ['?to=ann%40x.org&page=2&token=abc', '?to=[email]&page=2&token=[token]'],
    ['?to=alice%2540example.com&page=2', '?to=[email]&page=2'],
    ['/s?to=SRS0=hh=tt=example.com=alice@fwd.com#top', '/s?to=[email]#top'],
    ['https://x.com/u/alice@example.com/settings#frag', 'https://x.com/u/[email]/settings#frag'],
    // Token forms.
    ['token: abc123', 'token: [token]'],
    ['x-api-key: k-123', 'x-api-key: [token]'],
    ['Authorization: Token abc123def456', 'Authorization: [token]'],
    ['?pw=hunter2&otp=123456&auth=xyz', '?pw=[token]&otp=[token]&auth=[token]'],
    ['{"code": "123456"}', '{"code": "[token]"}'],
    ["{'token': 'abc'}", "{'token': '[token]'}"],
    ['{"password":"a\\"b c"}', '{"password":"[token]"}'],
    ['eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0', '[token]'],
  ])('scrubs %s', (input, output) => expect(scrub(input)).toBe(output));

  // Each input at 1x and 8x its size: linear work takes about 8 times as long, quadratic 64.
  // CPU time, not the wall clock: waiting for a busy machine's CPU doesn't count.
  it.each([
    ['dots', (n: number) => 'a.'.repeat(n / 2) + '@'],
    ['letters', (n: number) => 'a'.repeat(n) + '!'],
    ['digits', (n: number) => '1'.repeat(n) + '!'],
    ['dashes', (n: number) => 'a-'.repeat(n / 2) + '1'],
    ['spaces', (n: number) => ' '.repeat(n) + ':'],
    ['query', (n: number) => '?q=' + 'a'.repeat(n)],
    ['quotes', (n: number) => '":"'.repeat(n / 3)],
    ['keys', (n: number) => 'sk-'.repeat(n / 3)],
  ])('scrubs %s in linear time', (_, input) => {
    const fastest = (text: string) =>
      Math.min(
        ...Array.from({ length: 7 }, () => {
          const start = process.cpuUsage();
          scrub(text, Infinity);
          const used = process.cpuUsage(start);
          return used.user + used.system;
        }),
      );
    const small = input(24_000);
    const large = input(192_000);
    expect(fastest(large) / fastest(small)).toBeLessThan(24);
  });

  it('cuts long text', () => {
    expect(scrub('a'.repeat(3000))).toBe('a'.repeat(2000) + '…');
  });

  it('keeps ids and plain text', () => {
    expect(scrub('reconnecting_to_server_after_timeout skipping_message_without_body')).toBe(
      'reconnecting_to_server_after_timeout skipping_message_without_body',
    );
    expect(scrub('error code: 500, status code: ECONNRESET')).toBe(
      'error code: 500, status code: ECONNRESET',
    );
    expect(scrub('re_authenticate_session_now EYJ.not.jwt')).toBe(
      're_authenticate_session_now EYJ.not.jwt',
    );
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
