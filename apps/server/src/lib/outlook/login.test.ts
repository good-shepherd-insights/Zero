import { beforeEach, describe, expect, it, vi } from 'vitest';
import { outlookLogin } from './login';

vi.mock('../../env', () => ({
  env: { MICROSOFT_CLIENT_ID: 'id', MICROSOFT_CLIENT_SECRET: 'secret' },
}));

const asked: (string | null)[] = [];
const fetcher = (async (_url: string, init: RequestInit) => {
  asked.push((init.body as URLSearchParams).get('refresh_token'));
  const n = asked.length;
  return Response.json({ access_token: `a${n}`, refresh_token: `r${n}`, expires_in: 3600 });
}) as unknown as typeof fetch;
const onReplaced = vi.fn(async (_old: string, _next: string) => {});
const auth = { userId: 'ann', email: 'ann@one.test', accessToken: 'x', refreshToken: 'r0' };
const open = () => outlookLogin({ auth: { ...auth }, settings: { onReplaced } }, [], fetcher);

describe("an Outlook mailbox's login", () => {
  beforeEach(() => {
    asked.length = 0;
    onReplaced.mockReset().mockResolvedValue();
  });

  it('is renewed once for calls at the same moment, and kept until it runs out', async () => {
    const token = open();
    expect(await Promise.all([token(), token()])).toEqual(['a1', 'a1']);
    expect(await token()).toBe('a1');
    vi.useFakeTimers({ now: Date.now() + 3600_000 });
    expect(await token()).toBe('a2');
    vi.useRealTimers();
    expect(asked).toEqual(['r0', 'r1']);
    expect(onReplaced.mock.calls).toEqual([
      ['r0', 'r1'],
      ['r1', 'r2'],
    ]);
  });

  it('is not used when it could not be saved: the next call starts from the saved one', async () => {
    onReplaced.mockRejectedValueOnce(new Error('database is down'));
    const token = open();
    await expect(token()).rejects.toThrow('database is down');
    expect(await token()).toBe('a2');
    expect(asked).toEqual(['r0', 'r0']);
  });
});
