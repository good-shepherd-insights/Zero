import { mailboxSyncView } from './mailbox-sync-view';
import { describe, expect, it } from 'vitest';

const state: Parameters<typeof mailboxSyncView>[0] = {
  imported: false,
  importedThreads: 6310,
  remainingThreads: 18506,
  paused: false,
  reason: null,
  retryAt: 0,
  backfillResumeAt: 0,
  reconciling: false,
  quota: null,
};
const view = (change: Partial<typeof state>) => mailboxSyncView({ ...state, ...change }, 0);

describe('what the list says about the first import', () => {
  it('names a total only once the mailbox has been read to the end', () => {
    expect(view({ importedThreads: 0, remainingThreads: 0, reconciling: true })).toEqual({
      state: 'first',
      stored: 0,
    });
    expect(view({ importedThreads: 1240, reconciling: true })).toEqual({
      state: 'coming',
      stored: 1240,
    });
    expect(view({})).toEqual({ state: 'coming', stored: 6310, total: 24816 });
  });

  it('calls only a long wait for the provider a pause', () => {
    expect(view({ backfillResumeAt: 61_000 })?.state).toBe('coming');
    expect(view({ backfillResumeAt: 300_000 })?.state).toBe('paused');
    expect(view({ quota: { retryAt: 300_000 } })?.state).toBe('paused');
    expect(view({ reason: 'rate_limited', retryAt: 300_000 })?.state).toBe('paused');
    expect(view({ reason: 'transient', retryAt: 300_000 })?.state).toBe('coming');
  });

  it('tells a lost sign-in from another stop', () => {
    expect(view({ paused: true, reason: 'reauth_required' })?.state).toBe('signedOut');
    const refused = { paused: true, reason: 'permanent_403' };
    expect(view(refused)?.state).toBe('stopped');
    expect(view({ ...refused, refusals: 1 })?.state).toBe('stopped');
    expect(view({ ...refused, refusals: 2 })?.state).toBe('stoppedAgain');
  });

  it('says all mail is here only when it is, and nothing about new mail later', () => {
    expect(view({ imported: true, remainingThreads: 0 })?.state).toBe('done');
    expect(view({ imported: true, remainingThreads: 1 })).toBeNull();
    expect(view({ imported: true, remainingThreads: 0, reconciling: true })).toBeNull();
    expect(view({ imported: undefined })).toBeNull();
  });
});
