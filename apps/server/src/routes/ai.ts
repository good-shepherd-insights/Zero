import { AI_DISABLED_MESSAGE, isAiEnabledForUser, aiWorkOf, limitAi } from '../lib/ai-access';
import { systemPrompt } from '../services/call-service/system-prompt';
import { executeTool, unattendedTools } from '../lib/execute-tool';
import { Hono, type Context, type MiddlewareHandler } from 'hono';
import { sameSecret } from '../lib/same-secret';
import { generateText, isStepCount } from 'ai';
import { logError } from '../lib/log-error';
import { modelFor } from '../lib/ai-models';
import { createDb, uncached } from '../db';
import type { HonoContext } from '../ctx';
import { tools } from './agent/tools';
import { Tools } from '../types';
import { env } from '../env';
import { z } from 'zod';

type ToolsReturnType = Awaited<ReturnType<typeof tools>>;

export const aiRouter = new Hono<HonoContext>();

aiRouter.get('/', (c) => c.text('Twilio + ElevenLabs + AI Phone System Ready'));

// Add CORS headers for /do/* routes
aiRouter.use('/do/*', async (c, next) => {
  c.header('Access-Control-Allow-Origin', '*');
  c.header('Access-Control-Allow-Headers', 'Content-Type, X-Voice-Secret, X-Caller');
  c.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
  if (c.req.method === 'OPTIONS') {
    return c.text('');
  }
  return next();
});

/**
 * The voice service's calls: shut while DISABLE_CALLS is 'true', and only with the shared
 * secret, so a caller's phone number alone opens nothing.
 */
const voiceOnly: MiddlewareHandler<HonoContext> = async (c, next) => {
  if (env.DISABLE_CALLS === 'true')
    return c.json({ success: false, error: 'Not implemented' }, 400);
  if (!(await sameSecret(env.VOICE_SECRET, c.req.header('X-Voice-Secret'))))
    return c.json({ success: false, error: 'Unauthorized' }, 401);
  return next();
};
aiRouter.use('/do/*', voiceOnly);
aiRouter.use('/call', voiceOnly);

/** The verified caller's mailbox's AI scope, counted against its plan's AI limit, or a refusal. */
const callerMailbox = async (c: Context<HonoContext>) => {
  const caller = c.req.header('X-Caller');
  if (!caller) return c.json({ success: false, error: 'Unauthorized' }, 401);
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  try {
    const user = await db.query.user.findFirst({
      where: (user, { eq, and }) =>
        and(eq(user.phoneNumber, caller), eq(user.phoneNumberVerified, true), uncached),
    });
    if (!user) return c.json({ success: false, error: 'Unauthorized' }, 401);
    const connection = await db.query.connection.findFirst({
      where: (connection, { and, eq, or }) =>
        and(
          or(eq(connection.id, user.defaultConnectionId!), eq(connection.userId, user.id)),
          uncached,
        ),
    });
    if (!connection) return c.json({ success: false, error: 'Unauthorized' }, 401);
    if (!(await isAiEnabledForUser(user.id)))
      return c.json({ success: false, error: AI_DISABLED_MESSAGE }, 403);
    const work = await aiWorkOf(db, connection);
    // limitAi refuses only with `rateLimited`.
    if (
      await limitAi(work).then(
        () => false,
        () => true,
      )
    )
      return c.json({ success: false, error: 'Too many requests' }, 429);
    return work.scope;
  } finally {
    await conn.end().catch(() => {});
  }
};

aiRouter.post('/do/:action', async (c) => {
  const scope = await callerMailbox(c);
  if (scope instanceof Response) return scope;

  try {
    const action = c.req.param('action') as keyof ToolsReturnType;
    const body = await c.req.json();

    // Get all tools for this connection
    const toolset = unattendedTools(await tools(scope, { serverRag: action === Tools.InboxRag }));
    const tool = Object.hasOwn(toolset, action) ? toolset[action] : undefined;

    if (!tool) {
      return c.json({ success: false, error: `Tool '${action}' not found` }, 404);
    }

    const result = await executeTool(tool, body || {});
    return c.json({ success: true, result });
  } catch (error) {
    const requestId = logError(`ai tool ${c.req.param('action')}`, error, c, {
      id: scope.connectionId,
      org: scope.orgId,
    });
    return c.json({ success: false, error: 'The tool failed', requestId }, 400);
  }
});

aiRouter.post('/call', async (c) => {
  const { success, data } = await z
    .object({
      query: z.string(),
    })
    .safeParseAsync(await c.req.json());

  if (!success) return c.json({ success: false, error: 'Invalid request' }, 400);
  const scope = await callerMailbox(c);
  if (scope instanceof Response) return scope;

  const toolset = unattendedTools(await tools(scope));
  const { text } = await generateText({
    model: modelFor('voice', scope),
    system: systemPrompt,
    prompt: data.query,
    tools: toolset,
    stopWhen: isStepCount(10),
  });

  return new Response(text, {
    headers: { 'Content-Type': 'text/plain' },
  });
});
