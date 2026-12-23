import { beforeEach, describe, expect, it, vi } from 'vitest';

// Ann's tab shows `shop`; since then she opened `home` in another tab. `bobs` is someone else's.
const world = vi.hoisted(() => ({ header: undefined as string | undefined, signOut: vi.fn() }));
const row = (id: string) => ({
  id,
  email: `${id}@x.test`,
  providerId: 'cloudflare',
  mailType: null,
  accessToken: 'a',
  refreshToken: 'r',
});
const anns = ['shop', 'home'];
const db = {
  findActiveConnection: vi.fn(async () => row('home')),
  findUserConnection: vi.fn(async (id: string) => (anns.includes(id) ? row(id) : undefined)),
};
/** What each mailbox was asked to do. */
const asked: [mailbox: string, method: string, ...args: unknown[]][] = [];
const mailbox = (id: string) =>
  Object.fromEntries(
    ['create', 'modifyLabels', 'deleteAllSpam', 'bulkDelete', 'setupAuth'].map((method) => [
      method,
      async (...args: unknown[]) => {
        if (method !== 'setupAuth') asked.push([id, method, ...args]);
        return { success: true };
      },
    ]),
  );
const c = {
  var: { sessionUser: { id: 'ann' }, auth: { api: { signOut: world.signOut } } },
  req: { header: (name: string) => (name === 'X-Mailbox-Id' ? world.header : undefined), raw: {} },
  res: new Response(),
  executionCtx: { waitUntil: vi.fn() },
  header: vi.fn(),
};
vi.mock('hono/context-storage', () => ({ getContext: () => c }));
vi.mock('dormroom', () => ({ createClient: vi.fn() }));
vi.mock('../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../services/writing-style-service', () => ({ learnWritingStyle: vi.fn() }));
vi.mock('../env', () => ({
  env: {
    ZERO_DB: { idFromName: (id: string) => id, get: () => ({ setMetaData: async () => db }) },
    ZERO_DRIVER: {
      idFromName: (id: string) => id,
      get: (id: string) => ({ setMetaData: async () => mailbox(id) }),
    },
  },
}));

const { mailRouter } = await import('./routes/mail');
const { connectionsRouter } = await import('./routes/connections');
const ctx = { c, sessionUser: { id: 'ann' } } as never;
const mail = mailRouter.createCaller(ctx);
const connections = connectionsRouter.createCaller(ctx);

beforeEach(() => {
  vi.clearAllMocks();
  asked.length = 0;
  world.header = 'shop';
});

describe('a tab whose mailbox is not the one opened last', () => {
  it('replies from its own, also to an email both mailboxes got', async () => {
    // One email has the same id in every mailbox we host, so the id can't tell them apart.
    await mail.send({
      to: [{ email: 'bo@x.test' }],
      subject: 'Re: Hi',
      message: '<p>x</p>',
      threadId: 't-both',
      fromEmail: 'shop@x.test',
    });
    expect(asked).toEqual([
      // No other mailbox to put what is left of it in: it was written in this one.
      ['shop', 'create', expect.objectContaining({ fromEmail: 'shop@x.test' }), undefined],
    ]);
  });

  it('deletes, archives and empties spam in its own', async () => {
    await mail.bulkDelete({ ids: ['t-both'] });
    await mail.bulkArchive({ ids: ['t-both'] });
    await mail.deleteAllSpam();
    expect(asked.map(([id, method]) => [id, method])).toEqual([
      ['shop', 'bulkDelete'],
      ['shop', 'modifyLabels'],
      ['shop', 'deleteAllSpam'],
    ]);
  });

  it('is told its own mailbox is the open one', async () => {
    expect((await connections.getDefault())?.id).toBe('shop');
  });
});

it.each(['bobs', 'gone'])(
  'refuses the mailbox %s, without another one in its place',
  async (id) => {
    world.header = id;
    await expect(mail.deleteAllSpam()).rejects.toMatchObject({ reason: 'openMailboxGone' });
    expect(asked).toEqual([]);
    expect(db.findActiveConnection).not.toHaveBeenCalled();
    expect(world.signOut).not.toHaveBeenCalled();
    // How the tab learns which one it can show instead.
    expect((await connections.getDefault())?.id).toBe('home');
  },
);

it('uses the mailbox opened last for a request that names none', async () => {
  world.header = undefined;
  await mail.deleteAllSpam();
  expect(asked.map(([id]) => id)).toEqual(['home']);
  expect((await connections.getDefault())?.id).toBe('home');
});
