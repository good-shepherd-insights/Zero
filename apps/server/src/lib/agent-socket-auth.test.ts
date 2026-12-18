import { beforeEach, describe, expect, it, vi } from 'vitest';

const getSession = vi.fn();
const owner = vi.hoisted(() => ({ userId: 'alice' as string | undefined }));
vi.mock('./auth', () => ({ createAuth: () => ({ api: { getSession } }) }));
vi.mock('../env', () => ({ env: { HYPERDRIVE: { connectionString: 'postgres://test' } } }));
vi.mock('../db', () => ({
  createDb: () => ({
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (owner.userId ? [{ userId: owner.userId }] : []) }),
        }),
      }),
    },
    conn: { end: async () => {} },
  }),
}));

const { authorizeAgentRequest } = await import('./agent-socket-auth');
const request = (cookie?: string) =>
  new Request('https://api.example/agents/zero-agent/mailbox-1', {
    headers: cookie ? { Cookie: cookie } : {},
  });
const agent = (name: string) => ({ className: 'ZERO_AGENT', name });

describe('authorizeAgentRequest', () => {
  beforeEach(() => {
    getSession.mockReset().mockResolvedValue({ user: { id: 'alice' } });
    owner.userId = 'alice';
  });

  it('refuses a request with no session', async () => {
    expect(await authorizeAgentRequest(request(), agent('mailbox-1'))).toMatchObject({
      status: 401,
    });
    getSession.mockResolvedValue(null);
    expect(await authorizeAgentRequest(request('s=x'), agent('mailbox-1'))).toMatchObject({
      status: 401,
    });
  });

  it("refuses another user's mailbox agent", async () => {
    getSession.mockResolvedValue({ user: { id: 'mallory' } });
    expect(await authorizeAgentRequest(request('s=x'), agent('mailbox-1'))).toMatchObject({
      status: 403,
    });
  });

  it('refuses every other Durable Object binding', async () => {
    const zeroDriver = { className: 'ZERO_DRIVER', name: 'mailbox-1' };
    expect(await authorizeAgentRequest(request('s=x'), zeroDriver)).toMatchObject({
      status: 404,
    });
  });

  it('lets the owner reach their mailbox agent', async () => {
    expect(await authorizeAgentRequest(request('s=x'), agent('mailbox-1'))).toBeUndefined();
  });

  it('refuses a room that is no mailbox, so no room is shared between users', async () => {
    owner.userId = undefined;
    expect((await authorizeAgentRequest(request('s=x'), agent('general')))?.status).toBe(403);
  });
});
