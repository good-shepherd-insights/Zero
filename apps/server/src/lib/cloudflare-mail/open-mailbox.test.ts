import { beforeEach, describe, expect, it, vi } from 'vitest';

const createHostedMailbox = vi.fn(async () => ({ id: 'conn-1', address: 'me@hosted.test' }));
const deliverMail = vi.fn();
/** The Message-IDs of the threads that carry the practice tag. */
let tagged: string[] = [];
const listThreads = vi.fn(async (_params: object) => ({ threads: tagged.map((id) => ({ id })) }));
const writeLetters = vi.fn(async () => undefined);
const logError = vi.fn();
const removeMailboxes = vi.fn((_ids: string[], deleteRows: () => Promise<unknown>) => deleteRows());

vi.mock('../../env', () => ({ env: {} }));
const transitionMailbox = vi.fn(async () => true);
vi.mock('./mailboxes', () => ({
  createHostedMailbox: () => createHostedMailbox(),
  transitionMailbox: (...args: unknown[]) => transitionMailbox(...(args as [])),
  MailboxTakenError: class extends Error {},
}));
vi.mock('./domains', async (actual) => ({
  ...(await actual<typeof import('./domains')>()),
  domainSetup: vi.fn(),
}));
vi.mock('../log-error', () => ({ logError: (...args: unknown[]) => logError(...args) }));
vi.mock('../server-utils', () => ({
  getZeroDB: async () => ({
    findUser: async () => ({ defaultConnectionId: 'x' }),
    updateUser: vi.fn(),
  }),
  getZeroAgent: async () => ({
    retryMailboxSync: vi.fn(),
    deliverMail,
    createLabel: vi.fn(),
    getUserLabels: async () => [{ id: 'tag-1', name: 'Practice' }],
    listThreads,
    getThread: async (id: string) => ({ messages: [{ messageId: id }] }),
  }),
}));
vi.mock('../practice/write', () => ({ writeLetters: () => writeLetters() }));
vi.mock('../remove-mailbox', () => ({
  removeMailboxes: (...args: [string[], () => Promise<unknown>]) => removeMailboxes(...args),
}));

const {
  openHostedMailbox,
  openMailbox,
  openPendingMailbox,
  activatePendingMailbox,
  removePendingMailboxes,
} = await import('./open-mailbox');
const { domainSetup } = await import('./domains');

const env = {
  CLOUDFLARE_MAIL_WELCOME_FROM: 'hi@brand.test',
  VITE_PUBLIC_APP_URL: 'https://app.test',
} as never;
const input = {
  userId: 'u1',
  address: 'Me@hosted.test',
  domain: 'hosted.test',
  providerId: 'cloudflare' as const,
};

describe('openHostedMailbox', () => {
  beforeEach(() => vi.clearAllMocks());

  it('files the welcome only for a provider that greets', async () => {
    const db = {} as never;
    await openHostedMailbox((run) => run(db), env, { ...input, welcome: true });
    expect(deliverMail).toHaveBeenCalledTimes(1);
    await openHostedMailbox((run) => run(db), env, {
      ...input,
      providerId: 'aiinbx',
      welcome: false,
    });
    expect(deliverMail).toHaveBeenCalledTimes(1);
  });

  it('keeps the route error when the cleanup delete fails too, and logs the cleanup', async () => {
    const routeError = new Error('route failed');
    const cleanupError = new Error('delete failed');
    const db = { delete: () => ({ where: () => Promise.reject(cleanupError) }) } as never;
    await expect(
      openHostedMailbox((run) => run(db), env, {
        ...input,
        welcome: true,
        register: () => Promise.reject(routeError),
      }),
    ).rejects.toBe(routeError);
    expect(logError).toHaveBeenCalledWith(expect.stringContaining('cleanup'), cleanupError);
  });

  it('refuses a reserved address on a shared domain before creating anything', async () => {
    const shared = { ...(env as object), CLOUDFLARE_MAIL_SHARED_DOMAINS: 'hosted.test' } as never;
    await expect(
      openMailbox((run) => run({} as never), shared, {
        ...input,
        address: 'postmaster@hosted.test',
      }),
    ).rejects.toThrow('addressTaken');
    expect(createHostedMailbox).not.toHaveBeenCalled();
  });
});

describe('openPendingMailbox', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tagged = [];
  });
  const mine = { id: 'conn-1', address: 'me@hosted.test' };
  /** The user's own pending mailbox at the address, as the lookup finds it. */
  const open = (found: (typeof mine)[]) => {
    const where = async () => found;
    const db = { select: () => ({ from: () => ({ innerJoin: () => ({ where }) }) }) };
    return openPendingMailbox((run) => run(db as never), env, input);
  };

  const visit = '<practice.visit.conn-1@hosted.test>';
  const quote = '<practice.quote.conn-1@hosted.test>';
  const filed = () =>
    deliverMail.mock.calls.map(([raw, labels]) => [
      /^Message-ID: (.*)$/im.exec(new TextDecoder().decode(raw))?.[1]?.trim(),
      labels,
    ]);

  it('files practice mail that failed the first time when sign-up is finished again', async () => {
    deliverMail.mockRejectedValueOnce(new Error('storage down'));
    await open([]);
    expect(logError).toHaveBeenCalledOnce();
    deliverMail.mockClear();

    expect(await open([mine])).toEqual(mine);
    expect(createHostedMailbox).toHaveBeenCalledTimes(1);
    expect(filed()).toEqual([
      [visit, ['tag-1']],
      [quote, ['tag-1']],
    ]);
  });

  it('files only the practice mail that is missing, looking in every folder', async () => {
    tagged = [visit];
    await open([mine]);
    expect(listThreads).toHaveBeenCalledWith({ folder: '', labelIds: ['tag-1'] });
    expect(filed()).toEqual([[quote, ['tag-1']]]);
  });

  it('writes nothing when the mailbox has all its practice mail', async () => {
    tagged = [visit, quote];
    expect(await open([mine])).toEqual(mine);
    expect(writeLetters).not.toHaveBeenCalled();
    expect(deliverMail).not.toHaveBeenCalled();
  });
});

describe('activatePendingMailbox', () => {
  beforeEach(() => vi.clearAllMocks());
  const mailbox = { connectionId: 'p1', address: 'hello@acme.test', name: 'Ann' };

  it('routes the address, turns the mailbox on and greets it once', async () => {
    const registerAddress = vi.fn();
    vi.mocked(domainSetup).mockReturnValue({ registerAddress } as never);
    await activatePendingMailbox((run) => run({} as never), env, mailbox);
    expect(registerAddress).toHaveBeenCalledWith('hello@acme.test');
    expect(transitionMailbox).toHaveBeenCalledWith({}, 'p1', 'pending', 'active');
    expect(deliverMail).toHaveBeenCalledTimes(1);

    // A redelivered domain.live finds it already on: no second welcome.
    transitionMailbox.mockResolvedValueOnce(false);
    await activatePendingMailbox((run) => run({} as never), env, mailbox);
    expect(deliverMail).toHaveBeenCalledTimes(1);
  });
});

describe('removePendingMailboxes', () => {
  it('unsets a default among them, then removes them with their mail', async () => {
    const order: string[] = [];
    const db = {
      update: () => ({ set: () => ({ where: async () => order.push('unset default') }) }),
      delete: () => ({ where: async () => order.push('delete row') }),
    };
    await removePendingMailboxes((run) => run(db as never), ['p1']);
    expect(order).toEqual(['unset default', 'delete row']);
    expect(removeMailboxes).toHaveBeenCalledWith(['p1'], expect.any(Function));
  });
});
