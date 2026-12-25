import { callAction, type AgentAction, type AgentCall } from './call';
import { WorkerEntrypoint } from 'cloudflare:workers';
import type { ZeroEnv } from '../../env';

/** What outside agents can do in Mail; an action not listed here can't be called. */
const actions: Record<string, AgentAction> = {};

/** The one way in for outside agents, reached only by a Worker bound to it, never from the web. */
export class OutsideAgents extends WorkerEntrypoint<ZeroEnv> {
  call(call: AgentCall) {
    return callAction(actions, call);
  }
}
