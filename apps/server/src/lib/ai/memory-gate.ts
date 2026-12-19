import { ReasonError } from '../error-reasons';
import type { AiScope } from './scope';

/**
 * Memory (recall, facts, other-inbox grants, business shares) is for Maryland Insights' own AI
 * only, and closed by default: a scope opens it only once a server entry of ours has marked it
 * with ourAi. Any other caller, including ones added later (an outside AI app, voice, webhooks),
 * gets every other feature but no memory.
 */
export const ourAi = (scope: AiScope): AiScope => ({ ...scope, ourAi: true });

export const canUseMemory = (scope: AiScope) => scope.ourAi === true;

/** Every memory store opens through here. */
export const memoryScope = (scope: AiScope) => {
  if (!canUseMemory(scope)) throw new ReasonError('memoryAppOnly');
  return scope;
};
