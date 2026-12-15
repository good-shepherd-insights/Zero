import { beforeEach, describe, expect, it, vi } from 'vitest';

const createCloudflareMailbox = vi.fn(async () => ({ id: 'conn-1' }));
const updateUser = vi.fn();
const retryMailboxSync = vi.fn();

vi.mock('../../env', () => ({ env: { AIINBX_MAIL_DOMAINS: 'Cold.test, other.test' } }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: vi.fn(),
  getZeroDB: async () => ({ findUser: async () => ({ defaultConnectionId: null }), updateUser }),
  getZeroAgent: async () => ({ retryMailboxSync }),
}));
vi.mock('../../lib/mail-providers/cloudflare', () => ({
  withDb: (run: (db: unknown) => unknown) => run('db'),
}));
vi.mock('../../lib/cloudflare-mail/mailboxes', async (actual) => ({
  ...(await actual<typeof import('../../lib/cloudflare-mail/mailboxes')>()),
  createCloudflareMailbox: (...args: unknown[]) => createCloudflareMailbox(...(args as [])),
}));

const { aiInbxMailRouter } = await import('./aiinbx-mail');
const { MailboxTakenError } = await import('../../lib/cloudflare-mail/mailboxes');
const caller = aiInbxMailRouter.createCaller({ sessionUser: { id: 'user-1' } } as never);

describe('connections.aiinbx.createMailbox', () => {
  beforeEach(() => vi.clearAllMocks());

  it('creates an aiinbx mailbox on a configured AI Inbx domain', async () => {
    const result = await caller.createMailbox({ localPart: 'Sales', domain: 'cold.test', name: 'Sales' });
    expect(result).toEqual({ id: 'conn-1', address: 'sales@cold.test' });
    expect(createCloudflareMailbox).toHaveBeenCalledWith('db', {
      userId: 'user-1',
      address: 'sales@cold.test',
      domain: 'cold.test',
      name: 'Sales',
      dailySendLimit: 10,
      monthlySendLimit: 100,
      providerId: 'aiinbx',
    });
    expect(updateUser).toHaveBeenCalledWith({ defaultConnectionId: 'conn-1' });
    expect(retryMailboxSync).toHaveBeenCalled();
  });

  it('refuses a domain that is not an AI Inbx domain', async () => {
    await expect(
      caller.createMailbox({ localPart: 'sales', domain: 'dev-mail.example.com' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(createCloudflareMailbox).not.toHaveBeenCalled();
  });

  it('reports a taken address as a conflict', async () => {
    createCloudflareMailbox.mockRejectedValueOnce(new MailboxTakenError('This address is already taken'));
    await expect(caller.createMailbox({ localPart: 'sales', domain: 'cold.test' })).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});
