import { findMailProvider, mailProvider, mailProviders, signupStep } from './index';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../server-utils', () => ({ getZeroAgent: vi.fn() }));

describe('mail provider registry', () => {
  it('registers each provider once under its own id', () => {
    const ids = mailProviders.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(mailProvider(id).id).toBe(id);
  });

  it('refuses an unknown provider, and find reports it as absent', () => {
    expect(() => mailProvider('nope')).toThrow('Mail provider not supported: nope');
    expect(findMailProvider('nope')).toBeUndefined();
  });

  it('offers IMAP only when enabled, and Google only with its login configured', () => {
    expect(mailProvider('imap').available?.({ IMAP_ENABLED: 'true' } as never)).toBe(true);
    expect(mailProvider('imap').available?.({} as never)).toBe(false);
    const google = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' };
    expect(mailProvider('google').available?.(google as never)).toBe(true);
    expect(mailProvider('google').available?.({} as never)).toBe(false);
  });

  it.each(['cloudflare', 'aiinbx'])('offers to make a folder in a mailbox on %s', (id) => {
    expect(mailProvider(id).capabilities.labels.create).toBe(true);
  });

  it('offers label colours only where the mailbox saves them', () => {
    const saving = mailProviders.filter(({ capabilities }) => capabilities.labels.color);
    expect(saving.map(({ id }) => id)).toEqual(['google']);
  });

  it('brings outreach domains through connect only once AI Inbx, DNS and connect are set up', () => {
    const aiinbx = mailProvider('aiinbx');
    const setUp = {
      AIINBX_API_KEY: 'key',
      CLOUDFLARE_DNS_TOKEN: 'dns',
      CONNECT_URL: 'https://connect.test',
      CONNECT_API_KEY: 'ck',
    } as never;
    expect(signupStep(aiinbx, setUp)).toBe('domain-connect');
    expect(signupStep(aiinbx, { AIINBX_API_KEY: 'key' } as never)).toBeNull();
    expect(signupStep(mailProvider('cloudflare'), {} as never)).toBe('hosted');
    expect(signupStep(mailProvider('google'), {} as never)).toBeNull();
  });
});
