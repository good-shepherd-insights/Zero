import { beforeEach, describe, expect, it, vi } from 'vitest';

let reopened: { id: string } | undefined;
const unregisterAddress = vi.fn();
vi.mock('./cloudflare', () => ({
  cloudflare: { id: 'cloudflare', capabilities: {}, unregisterAddress },
}));
for (const name of ['aiinbx', 'aiinbx-linked', 'google', 'microsoft', 'imap'])
  vi.doMock(`./${name}`, () => {
    const key = name === 'aiinbx-linked' ? 'aiinbxLinked' : name;
    return { [key]: { id: key, capabilities: {} } };
  });
vi.mock('../server-utils', () => ({
  withFreshDb: (run: (db: unknown) => unknown) =>
    run({ query: { connection: { findFirst: async () => reopened } } }),
}));
const { unrouteMailbox } = await import('.');
const removed = { providerId: 'cloudflare', email: 'a@x.test', route: { needed: true } };

describe('unrouteMailbox', () => {
  beforeEach(() => vi.clearAllMocks());

  it('stops the route, and reports a failure so the wipe retries it', async () => {
    reopened = undefined;
    await unrouteMailbox(removed);
    expect(unregisterAddress).toHaveBeenCalledWith('a@x.test', { needed: true });
    unregisterAddress.mockRejectedValueOnce(new Error('offline'));
    await expect(unrouteMailbox(removed)).rejects.toThrow('offline');
  });

  it('keeps the route of a mailbox opened on the address since', async () => {
    reopened = { id: 'new' };
    await unrouteMailbox(removed);
    expect(unregisterAddress).not.toHaveBeenCalled();
  });
});
