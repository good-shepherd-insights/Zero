import { DEFAULT_MAIL_TYPE } from './mail-types';
import { describe, expect, it } from 'vitest';

describe('mail types', () => {
  // Reordering mail-types.json must not silently change what an unnamed type means.
  it('defaults to business mail', () => {
    expect(DEFAULT_MAIL_TYPE).toMatchObject({ id: 'business', provider: 'cloudflare' });
  });
});
