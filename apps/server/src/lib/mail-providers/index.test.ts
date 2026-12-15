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
});
