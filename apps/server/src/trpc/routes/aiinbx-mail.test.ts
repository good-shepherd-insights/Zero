import { beforeEach, describe, expect, it, vi } from 'vitest';

const createHostedMailbox = vi.fn(async () => ({ id: 'conn-1', address: 'sales@cold.test' }));
const updateUser = vi.fn();
const retryMailboxSync = vi.fn();
const deliverMail = vi.fn();
const memberBusiness = vi.fn(async (_db: unknown, _mailbox: unknown) => [{ id: 'biz' }]);

vi.mock('../../env', () => ({
  env: {
    AIINBX_MAIL_DOMAINS: 'Cold.test, other.test',
    CLOUDFLARE_MAIL_WELCOME_FROM: 'hi@brand.test',
  },
}));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: vi.fn(),
  getZeroDB: async () => ({ findUser: async () => ({ defaultConnectionId: null }), updateUser }),
  getZeroAgent: async () => ({ retryMailboxSync, deliverMail }),
  withDb: (run: (db: unknown) => unknown) => run('db'),
  withFreshDb: (run: (db: unknown) => unknown) => run('fresh'),
}));
vi.mock('../../lib/teams', () => ({
  MANAGERS: ['owner', 'admin'],
  memberBusiness: (db: unknown, mailbox: unknown) => memberBusiness(db, mailbox),
}));
vi.mock('../../lib/cloudflare-mail/mailboxes', async (actual) => ({
  ...(await actual<typeof import('../../lib/cloudflare-mail/mailboxes')>()),
  createHostedMailbox: (...args: unknown[]) => createHostedMailbox(...(args as [])),
}));

const { aiInbxMailRouter } = await import('./aiinbx-mail');
const { MailboxTakenError } = await import('../../lib/cloudflare-mail/mailboxes');
const { MailboxLimitError } = await import('../../lib/usage');
const caller = aiInbxMailRouter.createCaller({ sessionUser: { id: 'user-1' } } as never);

describe('connections.aiinbx.createMailbox', () => {
  beforeEach(() => vi.clearAllMocks());

  it('creates an aiinbx mailbox on a configured AI Inbx domain', async () => {
    const result = await caller.createMailbox({
      localPart: 'Sales',
      domain: 'cold.test',
      name: 'Sales',
    });
    expect(result).toEqual({ id: 'conn-1', address: 'sales@cold.test' });
    expect(createHostedMailbox).toHaveBeenCalledWith('db', {
      userId: 'user-1',
      address: 'sales@cold.test',
      domain: 'cold.test',
      name: 'Sales',
      providerId: 'aiinbx',
    });
    // Read past the cache, and not for a plain member.
    expect(memberBusiness).toHaveBeenCalledWith('fresh', {
      userId: 'user-1',
      email: 'sales@cold.test',
      roles: ['owner', 'admin'],
    });
    expect(updateUser).toHaveBeenCalledWith({ defaultConnectionId: 'conn-1' });
    expect(retryMailboxSync).toHaveBeenCalled();
    // Outreach mailboxes get no welcome, even with one configured.
    expect(deliverMail).not.toHaveBeenCalled();
  });

  it('refuses a domain that is not an AI Inbx domain', async () => {
    await expect(
      caller.createMailbox({ localPart: 'sales', domain: 'dev-mail.example.com' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(createHostedMailbox).not.toHaveBeenCalled();
  });

  it("refuses a user who doesn't run the domain's business", async () => {
    memberBusiness.mockResolvedValueOnce([]);
    await expect(
      caller.createMailbox({ localPart: 'sales', domain: 'cold.test' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(createHostedMailbox).not.toHaveBeenCalled();
  });

  it("refuses an address past the plan's AI Inbx mailbox allowance", async () => {
    createHostedMailbox.mockRejectedValueOnce(new MailboxLimitError());
    await expect(
      caller.createMailbox({ localPart: 'sales', domain: 'cold.test' }),
    ).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('reports a taken address as a conflict', async () => {
    createHostedMailbox.mockRejectedValueOnce(new MailboxTakenError('addressTaken'));
    await expect(
      caller.createMailbox({ localPart: 'sales', domain: 'cold.test' }),
    ).rejects.toMatchObject({
      code: 'CONFLICT',
    });
  });
});
