import { describe, expect, it } from 'vitest';
import { domainOf } from './domain-of';

describe('domainOf', () => {
  it('takes the bare host from what people type', () => {
    expect(domainOf('baysidecomfort.co')).toBe('baysidecomfort.co');
    expect(domainOf(' https://www.Bayside.co/about ')).toBe('bayside.co');
    expect(domainOf('http://shop.bayside.co')).toBe('shop.bayside.co');
  });
  it('refuses what is not a domain', () => {
    expect(domainOf('')).toBeNull();
    expect(domainOf('bayside')).toBeNull();
    expect(domainOf('not a site')).toBeNull();
  });
});
