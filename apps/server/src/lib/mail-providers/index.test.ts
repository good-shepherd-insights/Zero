import { findMailProvider, mailProvider, mailProviders } from './index';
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
    const google = {
      GOOGLE_CLIENT_ID: 'id',
      GOOGLE_CLIENT_SECRET: 'secret',
      EMAIL_PASSWORD_AUTH: 'true',
    };
    expect(mailProvider('google').available?.(google as never)).toBe(true);
    expect(mailProvider('google').available?.({ EMAIL_PASSWORD_AUTH: 'true' } as never)).toBe(
      false,
    );
  });
});
