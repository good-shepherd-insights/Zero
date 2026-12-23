import { privateAddress } from './private-address';
import { describe, expect, it } from 'vitest';

describe('privateAddress', () => {
  it('keeps the screen a page is', () => {
    expect(privateAddress('https://app.test/mail/inbox?q=from:ann#x')).toBe(
      'https://app.test/mail/inbox',
    );
    expect(privateAddress('/settings/danger-zone')).toBe('/settings/danger-zone');
  });

  it('hides any value in the path, whatever its route', () => {
    for (const secret of [
      'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1dF', // an invite id
      'QwErTyUiOpAsDfGhJkLzXcVbNmQwErTy', // all letters, mixed case
      'qwertyuiopasdfghjklzxcvbnmqwerty', // all small letters, longer than a route word
      'eyJhbGciOiJkaXIifQ..x_Y-z', // an unsubscribe token (base64url)
      'ann%40biz.test', // an encoded address
      'ann@biz.test',
      'a%2Fb', // an encoded slash
    ])
      expect(privateAddress(`https://app.test/invite/${secret}`)).toBe(
        'https://app.test/invite/:value',
      );
    expect(privateAddress('/unsubscribe/abc.DEF-123?one-click=1')).toBe('/unsubscribe/:value');
    expect(privateAddress('/mail/Label_123')).toBe('/mail/:value');
  });
});
