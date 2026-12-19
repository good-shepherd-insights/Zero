import { isAiEnabled, resolveAiSettings } from './ai-settings';
import type { AiSettings } from './schemas';
import { durableObjectStore, limitWithin } from './rate-limit-store';
import { RATE_LIMIT_TIMEOUT_MS } from './rate-limits';
import { aiPerMinuteOf, type PlanHolder } from './usage';
import { AiScopeError, ownerAiScope, type AiScope } from './ai/scope';
import { getZeroDB, withDb } from './server-utils';
import type { TRPCError } from '@trpc/server';
import { ReasonError } from './error-reasons';
import { logError } from './log-error';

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

/** A mailbox's AI scope and its holder's AI settings, or undefined if the mailbox is gone. */
export async function getMailboxAi(
  connectionId: string,
): Promise<{ scope: AiScope; settings: AiSettings } | undefined> {
  const scope = await mailboxAiScope(connectionId).catch((error: unknown) => {
    if (error instanceof AiScopeError) return undefined;
    throw error;
  });
  return scope && { scope, settings: await getUserAiSettings(scope.userId) };
}

/** The scope of a mailbox's own background work; throws AiScopeError if the mailbox is gone. */
export const mailboxAiScope = (connectionId: string) =>
  withDb((db) => ownerAiScope(db, connectionId));

/** The scope for one unit of a mailbox's AI work: `aiDisabled` when AI is off, see limitAi. */
export async function startMailboxAi(connectionId: string) {
  const ai = await getMailboxAi(connectionId);
  if (!ai || !isAiEnabled(ai.settings)) throw new ReasonError('aiDisabled');
  await limitAi(ai.scope);
  return ai.scope;
}

/**
 * Counts one unit of AI work against the holder's plan's aiPerMinute: the business's, or the
 * user's for a mailbox on no business's domain; `rateLimited` past it. Counted in the holder's
 * RateLimiter object, one transaction per hit, so parallel work can't pass the limit together. A
 * limit that can't be checked lets the work through and is logged, as for the routes' limits.
 */
export async function limitAi(scope: AiScope) {
  const holder: PlanHolder = scope.orgId ? `business:${scope.orgId}` : `user:${scope.userId}`;
  const key = `ratelimit:ai:${holder}`;
  const result = await withDb((db) => aiPerMinuteOf(db, holder))
    .then((tokens) =>
      limitWithin(durableObjectStore, key, { tokens, window: '1m' }, RATE_LIMIT_TIMEOUT_MS),
    )
    .catch(
      (error: unknown) =>
        void logError('ai limit unchecked', error, undefined, {
          path: key,
          id: scope.connectionId,
          org: scope.orgId,
          level: 'warn',
        }),
    );
  if (result?.success === false) throw new ReasonError('rateLimited');
}

export async function isAiEnabledForUser(userId: string): Promise<boolean> {
  return isAiEnabled(await getUserAiSettings(userId));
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
 * Wraps an AI procedure: `aiDisabled` when the user has turned AI off, `rateLimited` past the
 * plan's aiPerMinute (limitAi), and `aiFailed` or `rateLimited` when a model call fails (the original error
 * stays as the cause, which onError logs).
 */
export const guardAi = async <R extends { ok: boolean; error?: TRPCError }>(
  scope: AiScope,
  next: () => Promise<R>,
) => {
  await assertAiEnabled(scope.userId);
  await limitAi(scope);
  const res = await next();
  if (!res.ok && res.error?.code === 'INTERNAL_SERVER_ERROR')
    throw new ReasonError(aiErrorReason(res.error.cause), { cause: res.error.cause ?? res.error });
  return res;
};
