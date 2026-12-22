import { canRemove, firstName, splitAddress } from './team';
import { describe, expect, it } from 'vitest';

const derek = { role: 'member', email: 'derek@bayside.co' };

describe('canRemove', () => {
  it('lets admins remove members, and the owner admins too', () => {
    expect(canRemove('admin', derek, 'me@bayside.co')).toBe(true);
    expect(canRemove('owner', { ...derek, role: 'admin' }, 'me@bayside.co')).toBe(true);
    expect(canRemove('admin', { ...derek, role: 'admin' }, 'me@bayside.co')).toBe(false);
  });
  it('never the owner', () => {
    expect(canRemove('admin', { ...derek, role: 'owner' }, 'me@bayside.co')).toBe(false);
  });
  it('never yourself, whatever the case of the address', () => {
    expect(canRemove('admin', derek, 'Derek@Bayside.co')).toBe(false);
  });
  it('not as a member', () => {
    expect(canRemove('member', derek, 'me@bayside.co')).toBe(false);
  });
});

describe('firstName', () => {
  it('takes the first word, or the whole when there is one', () => {
    expect(firstName('Derek Lin')).toBe('Derek');
    expect(firstName('derek@bayside.co')).toBe('derek@bayside.co');
  });
});

describe('splitAddress', () => {
  it('splits at the last @', () => {
    expect(splitAddress('sales@bayside.co')).toEqual({ localPart: 'sales', domain: 'bayside.co' });
  });
});
