import { describe, expect, it, vi } from 'vitest';

vi.mock('../env', () => ({ env: {} }));
const { isZitadelCallback, readPerson, zitadelConfig } = await import('./zitadel');

const claims = (roles: object, more: object = {}) => ({
  sub: 'u1',
  email: 'a@b.test',
  email_verified: true,
  'urn:zitadel:iam:user:resourceowner:id': 'o1',
  business_name: 'Acme',
  'urn:zitadel:iam:org:project:roles': roles,
  ...more,
});

describe('readPerson', () => {
  it('takes the strongest role granted in their own business', () => {
    expect(
      readPerson(claims({ member: { o1: 'd' }, admin: { o1: 'd' }, owner: { o2: 'd' } })),
    ).toMatchObject({ sub: 'u1', orgId: 'o1', orgName: 'Acme', role: 'admin' });
  });
  it('has no role when none is granted there', () => {
    expect(readPerson(claims({ owner: { o2: 'd' } }))?.role).toBeNull();
  });
  it('refuses an unverified email', () => {
    expect(readPerson(claims({}, { email_verified: false }))).toBeNull();
  });
});

describe('zitadelConfig', () => {
  it('fails startup on a missing value', () => {
    const env = {
      ZITADEL_ISSUER: 'https://id.test',
      ZITADEL_CLIENT_ID: 'c',
      ZITADEL_CLIENT_SECRET: '',
      ZITADEL_PROJECT_ID: 'p',
      ZITADEL_CLOCK_SKEW_SECONDS: '5',
      ZITADEL_SESSION_SECONDS: '43200',
      ZITADEL_SERVICE_TOKEN: 't',
      ZITADEL_PRIVATE: { fetch },
    };
    expect(() => zitadelConfig(env)).toThrow();
  });
});

describe('isZitadelCallback', () => {
  it('is true only for the Zitadel callback', () => {
    expect(isZitadelCallback({ path: '/callback/:id', params: { id: 'zitadel' } })).toBe(true);
    expect(isZitadelCallback({ path: '/callback/:id', params: { id: 'google' } })).toBe(false);
    expect(isZitadelCallback({ path: '/link-social', params: {} })).toBe(false);
  });
});
