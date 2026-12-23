import { DEFAULT_MAIL_TYPE, mailTypeOf } from './mail-types';
import { describe, expect, it } from 'vitest';

describe('mail types', () => {
  // Reordering mail-types.json must not silently change what an unnamed type means.
  it('defaults to business mail', () => {
    expect(DEFAULT_MAIL_TYPE).toMatchObject({ id: 'business', provider: 'cloudflare' });
  });

  it.each([
    ['google', 'business'],
    ['imap', 'business'],
    ['cloudflare', 'business'],
    ['aiinbx', 'outreach'],
    ['aiinbxLinked', 'outreach'],
  ])('takes a %s mailbox nobody chose a type for as %s', (providerId, id) => {
    expect(mailTypeOf({ providerId, mailType: null }).id).toBe(id);
  });

  it('goes by the chosen type over the provider', () => {
    expect(mailTypeOf({ providerId: 'google', mailType: 'outreach' }).id).toBe('outreach');
  });

  it('never takes a type it does not know for business mail', () => {
    expect(() => mailTypeOf({ providerId: 'google', mailType: 'gone' })).toThrow('gone');
  });
});
