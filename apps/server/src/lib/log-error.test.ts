import { describe, expect, it } from 'vitest';
import { scrub } from './log-error';

describe('scrub', () => {
  it('hides addresses and tokens, keeps the rest', () => {
    expect(
      scrub('Sending to a.b+x@mail.example.com failed: Bearer abc.def; key zz0123456789abcdef0123456789abcdefzz'),
    ).toBe('Sending to [email] failed: [token] key [token]');
    expect(scrub('Daily sending limit reached')).toBe('Daily sending limit reached');
  });
});
