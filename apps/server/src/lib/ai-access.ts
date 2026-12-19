import { isAiEnabled, resolveAiSettings } from './ai-settings';
import type { AiSettings } from './schemas';
import { getZeroDB } from './server-utils';
import { connection } from '../db/schema';
import type { TRPCError } from '@trpc/server';
import { ReasonError } from './error-reasons';
import { eq } from 'drizzle-orm';
import { createDb } from '../db';
import { env } from '../env';

/**
 * Server-side lookups for the per-user AI settings, used to enforce the
 * "disable AI" switch on every AI entry point (tRPC, chat agent, MCP, voice,
 * background workflows).
 */

/** For the chat agent and REST routes, which send text; tRPC sends the `aiDisabled` reason. */
export const AI_DISABLED_MESSAGE = 'AI features are turned off in your settings.';

/** A user's AI settings, with defaults applied. */
export async function getUserAiSettings(userId: string): Promise<AiSettings> {
  const stored = await (await getZeroDB(userId)).findUserSettings();
  return resolveAiSettings(stored?.settings);
}

/** The connection's owner and their AI settings, or undefined if the connection is gone. */
export async function getConnectionAiSettings(
  connectionId: string,
): Promise<{ userId: string; settings: AiSettings } | undefined> {
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  let userId: string | undefined;
  try {
    const [row] = await db
      .select({ userId: connection.userId })
      .from(connection)
      .where(eq(connection.id, connectionId));
    userId = row?.userId;
  } finally {
    await conn.end().catch(() => {});
  }
  if (!userId) return undefined;
  return { userId, settings: await getUserAiSettings(userId) };
}

export async function isAiEnabledForUser(userId: string): Promise<boolean> {
  return isAiEnabled(await getUserAiSettings(userId));
}

/** Fails closed: a missing connection counts as disabled. */
export async function isAiEnabledForConnection(connectionId: string): Promise<boolean> {
  const user = await getConnectionAiSettings(connectionId);
  return !!user && isAiEnabled(user.settings);
}

/** Throws FORBIDDEN when the user has turned AI off. */
export async function assertAiEnabled(userId: string): Promise<void> {
  if (!(await isAiEnabledForUser(userId))) throw new ReasonError('aiDisabled');
}

/**
 * The reason a failed model call shows the user: `rateLimited` when the gateway or provider said
 * 429 anywhere in its cause chain (CloudflareAIError code 'rate-limit', or the AI SDK's
 * APICallError status), else `aiFailed`.
 */
export const aiErrorReason = (error: unknown): 'rateLimited' | 'aiFailed' => {
  for (let e = error, depth = 0; e instanceof Object && depth < 5; depth++) {
    if (('code' in e && e.code === 'rate-limit') || ('statusCode' in e && e.statusCode === 429))
      return 'rateLimited';
    e = (e as { cause?: unknown }).cause;
  }
  return 'aiFailed';
};

/**
 * Wraps an AI procedure: `aiDisabled` when the user has turned AI off, and `aiFailed` or
 * `rateLimited` when a model call fails (the original error stays as the cause, which onError logs).
 */
export const guardAi = async <R extends { ok: boolean; error?: TRPCError }>(
  userId: string,
  next: () => Promise<R>,
) => {
  await assertAiEnabled(userId);
  const res = await next();
  if (!res.ok && res.error?.code === 'INTERNAL_SERVER_ERROR')
    throw new ReasonError(aiErrorReason(res.error.cause), { cause: res.error.cause ?? res.error });
  return res;
};
