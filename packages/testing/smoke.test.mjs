import { expect, it } from 'vitest';
import { totp } from './smoke.mjs';

it('makes the RFC 6238 SHA-1 code', () => {
  // RFC 6238 appendix B, secret "12345678901234567890", T = 59 s: 94287082.
  expect(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 59000)).toBe('287082');
  expect(totp('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ', 1111111109000)).toBe('081804');
});
