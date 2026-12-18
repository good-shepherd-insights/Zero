import { describe, expect, it, vi } from 'vitest';

const openMailbox = vi.fn(async () => ({ id: 'c1', address: 'ann@shared.test' }));

vi.mock('../../env', () => ({
  env: { CLOUDFLARE_MAIL_WELCOME_FROM: 'Welcome@shared.test' },
}));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: vi.fn(),
  withDb: (run: (db: unknown) => unknown) => run('db'),
}));
vi.mock('../../lib/cloudflare-mail/domains', () => ({
  connectOrigin: () => null,
  domainList: () => [],
  domainSetup: () => ({
    status: async (domain: string) => ({
      domain,
      state: 'live',
      records: [],
      shared: true,
      ownerId: null,
    }),
  }),
}));
vi.mock('../../lib/cloudflare-mail/open-mailbox', () => ({ openMailbox }));

const { cloudflareMailRouter, reservedLocalParts } = await import('./cloudflare-mail');
const caller = cloudflareMailRouter.createCaller({ sessionUser: { id: 'user-1' } } as never);

describe('connections.cloudflare.createMailbox on a shared domain', () => {
  it('refuses role addresses and the welcome sender, and opens any other', async () => {
    for (const localPart of ['postmaster', 'Abuse', 'welcome'])
      await expect(caller.createMailbox({ localPart, domain: 'shared.test' })).rejects.toThrow(
        'already taken',
      );
    expect(openMailbox).not.toHaveBeenCalled();
    await caller.createMailbox({ localPart: 'ann', domain: 'shared.test' });
    expect(openMailbox).toHaveBeenCalledOnce();
  });

  it('takes a configured list in place of the role addresses', () => {
    expect(reservedLocalParts({ CLOUDFLARE_MAIL_RESERVED_LOCAL_PARTS: ' Boss , ceo' })).toEqual([
      'boss',
      'ceo',
    ]);
  });
});
