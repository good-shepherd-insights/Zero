import { beforeEach, describe, expect, it, vi } from 'vitest';

const getMcpSession = vi.fn();
const aiEnabled = vi.fn();
vi.mock('./auth', () => ({ createAuth: () => ({ api: { getMcpSession } }) }));
vi.mock('./ai-access', () => ({
  AI_DISABLED_MESSAGE: 'AI off',
  isAiEnabledForUser: (userId: string) => aiEnabled(userId),
}));
vi.mock('../db', () => ({ createDb: vi.fn() }));
vi.mock('../env', () => ({ env: {} }));

const { authorizeMcpRequest } = await import('./agent-socket-auth');
const request = (token?: string) =>
  new Request('https://api.example/mcp/thinking/sse', {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });

describe('authorizeMcpRequest', () => {
  beforeEach(() => {
    getMcpSession.mockReset();
    aiEnabled.mockReset().mockResolvedValue(true);
  });

  it('refuses a request without a token', async () => {
    expect(await authorizeMcpRequest(request())).toMatchObject({ status: 401 });
    expect(getMcpSession).not.toHaveBeenCalled();
  });

  it('refuses a token with no session', async () => {
    getMcpSession.mockResolvedValue(null);
    expect(await authorizeMcpRequest(request('bad'))).toMatchObject({ status: 401 });
  });

  it('refuses a user who turned AI off', async () => {
    getMcpSession.mockResolvedValue({ userId: 'u1' });
    aiEnabled.mockResolvedValue(false);
    expect(await authorizeMcpRequest(request('good'))).toMatchObject({ status: 403 });
  });

  it('lets a valid token through as its user', async () => {
    getMcpSession.mockResolvedValue({ userId: 'u1' });
    expect(await authorizeMcpRequest(request('good'))).toEqual({ userId: 'u1' });
  });
});
