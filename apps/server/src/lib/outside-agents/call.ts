import { durableObjectStore, limitWithin, type RateLimitStore } from '../rate-limit-store';
import { agentsConfig, NEEDS_APPROVAL, type AgentPermission } from './config';
import { isReasonError, type ErrorReason } from '../error-reasons';
import { isAiEnabled, resolveAiSettings } from '../ai-settings';
import { mailboxScope, type AiScope } from '../ai/scope';
import { RATE_LIMIT_TIMEOUT_MS } from '../rate-limits';
import { openGrant, type OpenGrant } from './grants';
import { agentCall } from '../../db/schema';
import { withDb } from '../server-utils';
import { logError } from '../log-error';
import type { z } from 'zod';

/**
 * One thing an outside agent can do in a mailbox. It gets that mailbox's scope, which never opens
 * memory (lib/ai/memory-gate), and doesn't know which agent asked.
 */
export type AgentAction<Input = unknown> = {
  permission: AgentPermission;
  input: z.ZodType<Input>;
  run(scope: AiScope, input: Input): Promise<unknown>;
};

export type AgentCall = { grantId: string; connectionId: string; action: string; input: unknown };

type Refusal =
  | ErrorReason
  | 'accessEnded'
  | 'unknownAction'
  | 'notAllowed'
  | 'needsApproval'
  | 'badInput';
export type AgentResult = { ok: true; value: unknown } | { ok: false; reason: Refusal };

const refuse = (reason: Refusal): AgentResult => ({ ok: false, reason });

/** Counts the call against one of its limits; throws when that can't be checked. */
const withinLimit = async (
  store: RateLimitStore,
  kind: keyof typeof agentsConfig.limits,
  id: string,
) =>
  (
    await limitWithin(
      store,
      `ratelimit:outside-${kind}:${id}`,
      agentsConfig.limits[kind],
      RATE_LIMIT_TIMEOUT_MS,
    )
  ).success;

const runAction = async (
  action: AgentAction | undefined,
  { settings, permissions }: OpenGrant,
  scope: AiScope | undefined,
  given: unknown,
): Promise<AgentResult> => {
  if (!isAiEnabled(resolveAiSettings(settings))) return refuse('aiDisabled');
  if (!action) return refuse('unknownAction');
  if (!scope || !permissions.includes(action.permission)) return refuse('notAllowed');
  if (NEEDS_APPROVAL.includes(action.permission)) return refuse('needsApproval');
  const input = action.input.safeParse(given);
  if (!input.success) return refuse('badInput');
  return { ok: true, value: await action.run(scope, input.data) };
};

/**
 * Runs one of `actions` for an outside agent. Everything is checked here, on each call: the limits
 * (the agent's own before any database read), that the grant still holds, that its person has AI
 * on, the permission and the mailbox. The log gets the action and how it ended, never what it read
 * or wrote. Calls past a limit or after access ended, and faults before the action, aren't logged
 * there: a flood would fill it.
 */
export const callAction = async (
  actions: Record<string, AgentAction>,
  { grantId, connectionId, action: name, input }: AgentCall,
  store: RateLimitStore = durableObjectStore,
): Promise<AgentResult> => {
  const action = Object.hasOwn(actions, name) ? actions[name] : undefined;
  // An unknown name is the agent's own text, so it is never kept.
  const logName = action ? name : 'unknown';
  const failed = (error: unknown) => {
    if (isReasonError(error)) return refuse(error.reason);
    logError('outside agent', error, undefined, { path: logName, id: grantId });
    return refuse('unexpected');
  };
  try {
    if (!(await withinLimit(store, 'agent', grantId))) return refuse('rateLimited');
    const found = await withDb(async (db) => {
      const grant = await openGrant(db, grantId);
      const mailbox = grant?.mailboxes.find(({ id }) => id === connectionId);
      return grant && { grant, scope: mailbox && (await mailboxScope(db, mailbox)) };
    });
    if (!found) return refuse('accessEnded');
    const { grant, scope } = found;
    const shared = await Promise.all([
      withinLimit(store, 'person', grant.userId),
      !scope?.orgId || withinLimit(store, 'business', scope.orgId),
    ]);
    if (shared.includes(false)) return refuse('rateLimited');

    const result = await runAction(action, grant, scope, input).catch(failed);
    await withDb((db) =>
      db.insert(agentCall).values({
        id: crypto.randomUUID(),
        grantId,
        action: logName,
        outcome: result.ok ? 'done' : result.reason,
        createdAt: new Date(),
      }),
    ).catch((error) => logError('outside agent log', error, undefined, { path: logName }));
    return result;
  } catch (error) {
    return failed(error);
  }
};
