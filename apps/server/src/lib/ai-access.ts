import { AiScopeError, mailboxScope, ownerAiScope, type AiScope, type Mailbox } from './ai/scope';
import { aiPerMinuteOf, aiWorkflowsOf, recordUsage, type PlanHolder } from './usage';
import { durableObjectStore, limitWithin } from './rate-limit-store';
import { isAiEnabled, resolveAiSettings } from './ai-settings';
import { RATE_LIMIT_TIMEOUT_MS } from './rate-limits';
import { getZeroDB, withDb } from './server-utils';
import { ReasonError } from './error-reasons';
import type { TRPCError } from '@trpc/server';
import type { AiSettings } from './schemas';
import { ourAi } from './ai/memory-gate';
import { logError } from './log-error';
import type { DB } from '../db';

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

/**
 * One unit of AI work: whose it is, and how much AI work a minute its holder's plan allows (the
 * business's, or the user's for a mailbox on no business's domain).
 */
export type AiWork = { scope: AiScope; perMinute: number };

const holderOf = (scope: AiScope): PlanHolder =>
  scope.orgId ? `business:${scope.orgId}` : `user:${scope.userId}`;

/** Whether `scope`'s holder's plan runs the AI mail workflows. */
export const aiWorkflowsAllowed = (scope: AiScope) =>
  withDb((db) => aiWorkflowsOf(db, holderOf(scope)));

/** Tells billing one AI workflow run of `scope`'s holder happened; `key` names the run. */
export const recordAiRun = (scope: AiScope, key: string) =>
  recordUsage(withDb, () => holderOf(scope), 'aiRuns', 1, key);

const workOf = async (db: DB, scope: AiScope): Promise<AiWork> => ({
  scope,
  perMinute: await aiPerMinuteOf(db, holderOf(scope)),
});

/** The AI work of a mailbox row its user already loaded, on the caller's connection. */
export const aiWorkOf = async (db: DB, mailbox: Mailbox) =>
  workOf(db, await mailboxScope(db, mailbox));

/** aiWorkOf on a connection of its own. */
export const mailboxWork = (mailbox: Mailbox) => withDb((db) => aiWorkOf(db, mailbox));

/** A mailbox's AI work and its holder's AI settings, or undefined if the mailbox is gone. */
export async function getMailboxAi(
  connectionId: string,
): Promise<{ work: AiWork; settings: AiSettings } | undefined> {
  // The mailbox's own AI, run by its Durable Object (chat, facts, indexing): ours, so memory opens.
  const work = await withDb(async (db) =>
    workOf(db, ourAi(await ownerAiScope(db, connectionId))),
  ).catch((error: unknown) => {
    if (error instanceof AiScopeError) return undefined;
    throw error;
  });
  return work && { work, settings: await getUserAiSettings(work.scope.userId) };
}

/** The scope for one unit of a mailbox's AI work: `aiDisabled` when AI is off, see limitAi. */
export async function startMailboxAi(connectionId: string) {
  const ai = await getMailboxAi(connectionId);
  if (!ai || !isAiEnabled(ai.settings)) throw new ReasonError('aiDisabled');
  await limitAi(ai.work);
  return ai.work.scope;
}

/**
 * Counts one unit of AI work against its plan's aiPerMinute; `rateLimited` past it. Counted in
 * the holder's RateLimiter object, one transaction per hit, so parallel work can't pass the limit
 * together. A limit that can't be checked lets the work through and logs its key, every time.
 */
export async function limitAi({ scope, perMinute }: AiWork) {
  const key = `ratelimit:ai:${holderOf(scope)}`;
  const limit = { tokens: perMinute, window: '1m' } as const;
  const result = await limitWithin(durableObjectStore, key, limit, RATE_LIMIT_TIMEOUT_MS).catch(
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
  work: AiWork,
  next: () => Promise<R>,
) => {
  await assertAiEnabled(work.scope.userId);
  await limitAi(work);
  const res = await next();
  if (!res.ok && res.error?.code === 'INTERNAL_SERVER_ERROR')
    throw new ReasonError(aiErrorReason(res.error.cause), { cause: res.error.cause ?? res.error });
  return res;
};
