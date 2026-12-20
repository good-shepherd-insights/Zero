import { describe, expect, it, vi } from 'vitest';

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../teams', () => ({ memberBusiness: () => ({}) }));
vi.mock('../server-utils', () => ({ getZeroAgent: vi.fn(), withDb: vi.fn() }));
vi.mock('../mail-providers', () => ({
  mailProviders: [
    { id: 'cloudflare', capabilities: { recall: true } },
    { id: 'imap', capabilities: { recall: false } },
  ],
}));
const { contextFor, mailboxMemoryStore } = await import('./context');
const { orgShareStore, otherMailboxes, setMailboxGrant, sharedLayer } = await import(
  './context/shared'
);
const { recallContext } = await import('../memory/recall');
const { meaningIndex } = await import('../memory/meaning');
const { ourAi } = await import('./memory-gate');

const db = {} as never;
const unmarked = { orgId: 'biz', connectionId: 'box', userId: 'u' };
const input = { query: 'invoice' };

// Each store a caller could open. Closed by default: only a scope our own entry marked opens one.
const stores = {
  facts: (s: typeof unmarked) => mailboxMemoryStore(db, s),
  shares: (s: typeof unmarked) => orgShareStore(db, s),
  otherInboxes: (s: typeof unmarked) => otherMailboxes(db, s),
  grant: (s: typeof unmarked) => setMailboxGrant(db, s, 'other', true),
  sharedLayer: (s: typeof unmarked) => sharedLayer(db, s, input),
  recall: (s: typeof unmarked) => recallContext(s, input),
  meaning: (s: typeof unmarked) => meaningIndex(s),
};

describe('memory is for our own AI only', () => {
  it.each(Object.entries(stores))('%s refuses a caller nobody marked', async (_name, open) => {
    await expect((async () => open(unmarked))()).rejects.toMatchObject({
      reason: 'memoryAppOnly',
    });
  });

  it('opens for a scope our entry marked', () => {
    expect(() => mailboxMemoryStore(db, ourAi(unmarked))).not.toThrow();
    expect(() => meaningIndex(ourAi(unmarked))).not.toThrow();
  });

  it('leaves memory out of an unmarked caller’s prompt instead of failing it', async () => {
    // No business, so the org layer needs no db; a memory layer would reject.
    await expect(contextFor(db, { ...unmarked, orgId: null }, 'compose', input)).resolves.toBe('');
  });
});
