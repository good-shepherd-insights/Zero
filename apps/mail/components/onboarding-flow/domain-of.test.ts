import { addressDomain, domainOf } from './domain-of';
import { describe, expect, it } from 'vitest';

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

describe('addressDomain', () => {
  it('gives the business address domain only when the hosted type was chosen or never asked', () => {
    const domain = 'bayside.co';
    expect(addressDomain({ step: 'x', domain })).toBe(domain);
    expect(addressDomain({ step: 'x', domain, mailboxSteps: ['hosted', 'domain-connect'] })).toBe(
      domain,
    );
    expect(addressDomain({ step: 'x', domain, mailboxSteps: ['domain-connect'] })).toBeUndefined();
  });
});
