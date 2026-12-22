import { beforeEach, describe, expect, it, vi } from 'vitest';
import { and, eq, or, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import * as schema from '../db/schema';

const env: Record<string, unknown> = { HYPERDRIVE: { connectionString: '' } };
const execute = vi.fn(async () => 'done');
const findUser = vi.fn();
vi.mock('../env', () => ({ env }));
const findConnection = vi.fn(async (_query: unknown) => ({ id: 'conn-1' }));
vi.mock('../db', async (actual) => ({
  ...(await actual<typeof import('../db')>()),
  createDb: () => ({
    db: {
      query: {
        user: { findFirst: findUser },
        connection: { findFirst: findConnection },
      },
    },
    conn: { end: async () => {} },
  }),
}));
vi.mock('./agent/tools', async () => {
  const { tool } = await import('ai');
  const { z } = await import('zod');
  return {
    tools: async () => ({
      getThread: tool({ inputSchema: z.object({ id: z.string() }), execute }),
      sendEmail: tool({ inputSchema: z.object({}), needsApproval: true, execute }),
    }),
  };
});
vi.mock('../lib/ai-access', () => ({
  AI_DISABLED_MESSAGE: 'off',
  isAiEnabledForUser: async () => true,
  limitAi: async () => {},
  aiWorkOf: async (_db: unknown, mailbox: { id: string }) => ({
    scope: { orgId: null, connectionId: mailbox.id, userId: 'u1' },
    perMinute: 5,
  }),
}));
vi.mock('../lib/ai-models', () => ({ modelFor: () => ({}) }));
const logError = vi.fn(() => 'req');
vi.mock('../lib/log-error', () => ({ logError }));
vi.mock('../services/call-service/system-prompt', () => ({ systemPrompt: '' }));
vi.mock('ai', async (importOriginal) => ({
  ...(await importOriginal<typeof import('ai')>()),
  generateText: async () => ({ text: 'spoken answer' }),
}));

const { aiRouter } = await import('./ai');
const PHONE = '+15550100';
const post = (
  path: string,
  headers: Record<string, string> = {},
  body: unknown = path.startsWith('/do/') ? { id: 'thread-1' } : { query: 'hi' },
) =>
  aiRouter.request(path, {
    method: 'POST',
    headers: { 'X-Caller': PHONE, 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });

describe('voice routes', () => {
  beforeEach(() => {
    env.VOICE_SECRET = 'voice-secret';
    env.DISABLE_CALLS = '';
    execute.mockClear();
    findUser.mockReset().mockResolvedValue({ id: 'u1', defaultConnectionId: 'conn-1' });
  });

  it('finds the caller and their mailbox past the database cache', async () => {
    await post('/do/getThread', { 'X-Voice-Secret': 'voice-secret' });
    const where = (find: typeof findUser | typeof findConnection, table: object) => {
      const [query] = find.mock.lastCall as [{ where: (table: object, ops: object) => SQL }];
      return new PgDialect().sqlToQuery(query.where(table, { and, eq, or })).sql;
    };
    expect(where(findUser, schema.user)).toContain('now()');
    expect(where(findConnection, schema.connection)).toContain('now()');
  });

  it('refuses every call while the secret is unset', async () => {
    env.VOICE_SECRET = undefined;
    expect((await post('/do/getThread')).status).toBe(401);
    expect((await post('/call')).status).toBe(401);
    expect(execute).not.toHaveBeenCalled();
  });

  it('refuses a wrong or empty secret on every route', async () => {
    for (const path of ['/do/getThread', '/call'])
      for (const secret of ['guess', ''])
        expect((await post(path, { 'X-Voice-Secret': secret })).status, `${path} ${secret}`).toBe(
          401,
        );
    expect(findUser).not.toHaveBeenCalled();
  });

  it("never runs a tool that needs the user's approval", async () => {
    const res = await post('/do/sendEmail', { 'X-Voice-Secret': 'voice-secret' }, {});
    expect(res.status).toBe(404);
    expect(execute).not.toHaveBeenCalled();
  });

  it('runs only the tools themselves, not object built-ins', async () => {
    const res = await post('/do/toString', { 'X-Voice-Secret': 'voice-secret' });
    expect(res.status).toBe(404);
  });

  it('stays shut while calls are disabled, tools included', async () => {
    env.DISABLE_CALLS = 'true';
    const headers = { 'X-Voice-Secret': 'voice-secret' };
    expect((await post('/do/getThread', headers)).status).toBe(400);
    expect((await post('/call', headers)).status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it("refuses input that does not match the tool's schema before running it", async () => {
    const headers = { 'X-Voice-Secret': 'voice-secret' };
    expect((await post('/do/getThread', headers, { id: 42 })).status).toBe(400);
    expect((await post('/do/getThread', headers, {})).status).toBe(400);
    expect(execute).not.toHaveBeenCalled();
  });

  it('runs the tool for a verified caller with the secret, without logging the number', async () => {
    const logs = (['log', 'warn', 'error', 'info', 'debug'] as const).map((level) =>
      vi.spyOn(console, level),
    );
    const headers = { 'X-Voice-Secret': 'voice-secret' };
    expect((await post('/do/getThread', headers)).status).toBe(200);
    expect(await (await post('/call', headers)).text()).toBe('spoken answer');
    expect(execute).toHaveBeenCalledOnce();
    expect(
      JSON.stringify([...logs.map((log) => log.mock.calls), logError.mock.calls]),
    ).not.toContain(PHONE);
  });
});
