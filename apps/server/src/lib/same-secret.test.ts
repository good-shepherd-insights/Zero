import { describe, expect, it } from 'vitest';
import { sameSecret } from './same-secret';

describe('sameSecret', () => {
  it('matches only the configured secret, and nothing when none is set', async () => {
    expect(await sameSecret('s3cret', 's3cret')).toBe(true);
    expect(await sameSecret('s3cret', 's3cre')).toBe(false);
    expect(await sameSecret('s3cret', undefined)).toBe(false);
    expect(await sameSecret(undefined, undefined)).toBe(false);
    expect(await sameSecret('', '')).toBe(false);
  });
});
