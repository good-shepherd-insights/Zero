import { getMailLoadState } from './mail-load-state';
import { describe, expect, it } from 'vitest';

describe('mail loading states', () => {
  const idle = { hasData: false, isPending: false, isFetching: false, isError: false };

  it('shows a skeleton only while waiting for data', () => {
    expect(getMailLoadState({ ...idle, isPending: true })).toBe('loading');
    expect(getMailLoadState({ ...idle, isFetching: true })).toBe('loading');
  });

  it('shows failures instead of leaving a permanent skeleton', () => {
    expect(getMailLoadState({ ...idle, isError: true })).toBe('error');
  });

  it('allows retrying successful reads whose thread has not been imported yet', () => {
    expect(getMailLoadState(idle)).toBe('unavailable');
  });

  it('keeps waiting for an email still being imported, and offers a retry once that stopped', () => {
    expect(getMailLoadState({ ...idle, importing: true })).toBe('loading');
    expect(getMailLoadState({ ...idle, importing: true, importBlocked: true })).toBe('error');
    expect(
      getMailLoadState({ ...idle, importing: true, importBlocked: true, isFetching: true }),
    ).toBe('loading');
  });

  it('offers no retry while the mailbox must sign in again: it could not help', () => {
    const signedOut = { ...idle, signedOut: true };
    expect(getMailLoadState({ ...signedOut, isError: true })).toBe('loading');
    expect(getMailLoadState({ ...signedOut, importing: true, importBlocked: true })).toBe(
      'loading',
    );
    expect(getMailLoadState({ ...signedOut, hasData: true })).toBe('ready');
  });

  it('shows loading again during a retry, even if the previous read failed', () => {
    expect(getMailLoadState({ ...idle, isError: true, isFetching: true })).toBe('loading');
  });

  it('keeps existing data visible during refreshes and refresh failures', () => {
    expect(getMailLoadState({ ...idle, hasData: true, isFetching: true })).toBe('ready');
    expect(getMailLoadState({ ...idle, hasData: true, isError: true })).toBe('ready');
  });
});
