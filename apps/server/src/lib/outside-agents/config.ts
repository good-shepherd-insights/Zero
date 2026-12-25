import { durationMs, type Duration } from '../rate-limit-store';
import config from './agents.json';
import { z } from 'zod';

const limit = z
  .object({
    tokens: z.number().int().positive(),
    window: z.custom<Duration>(
      (value) => typeof value === 'string' && durationMs(value as Duration) > 0,
    ),
  })
  .strict();

export const agentsConfig = z
  .object({
    /** The lengths of access a person can choose; there is no access without an end. */
    endsAfterDays: z.array(z.number().int().positive()).nonempty(),
    /** How long the log of an agent's calls is kept, and a grant after it ended. */
    keepLogDays: z.number().int().positive(),
    /** Calls allowed for one agent, for all of one person's agents, and for all of a business's. */
    limits: z.object({ agent: limit, person: limit, business: limit }).strict(),
  })
  .strict()
  .parse(config);

/** What a person can let an outside agent do, each chosen by itself. */
export const AGENT_PERMISSIONS = ['read', 'draft', 'screen', 'organize', 'send'] as const;
export type AgentPermission = (typeof AGENT_PERMISSIONS)[number];

/**
 * The person approves each request of these in Mail, whatever they allowed before. When they can
 * run, the call's log row must be written before the action, not after it as in callAction.
 */
export const NEEDS_APPROVAL: readonly AgentPermission[] = ['organize', 'send'];
