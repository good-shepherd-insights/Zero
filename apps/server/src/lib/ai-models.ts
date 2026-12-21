import { generateText, wrapLanguageModel, type LanguageModel } from 'ai';
import { durableObjectStore, limitWithin } from './rate-limit-store';
import { RATE_LIMIT_TIMEOUT_MS } from './rate-limits';
import { createAI } from 'agents/models/ai-sdk';
import { ReasonError } from './error-reasons';
import type { AiScope } from './ai/scope';
import { logError } from './log-error';
import config from './ai-models.json';
import limits from './ai-limits.json';
import { env } from '../env';
import { z } from 'zod';

/**
 * Which model each AI task uses, and its reasoning effort. ai-models.json is checked at startup
 * like brand.json: an unknown or missing task, or a model id Cloudflare can't route, fails at load.
 * Every task has its own key, even when two share a model, so changing one never moves another.
 */
/** A Workers AI model (`@cf/...`), an AI Gateway catalog model (`anthropic/...`) or a dynamic route. */
const model = z.templateLiteral([z.string().min(1), '/', z.string().min(1)]);
/**
 * Set for every reasoning model, never left to its default (glm-5.3's is "max"); null turns
 * reasoning off where the model allows it. glm-5.3 takes only low and high: it runs medium as max.
 */
const text = z
  .object({ model, reasoningEffort: z.enum(['low', 'medium', 'high']).nullable().optional() })
  .strict();
const only = <T extends z.ZodType>(id: T) => z.object({ model: id }).strict();

const schema = z
  .object({
    compose: text,
    subject: text,
    voice: text,
    assistant: text,
    searchQuery: text,
    webSearch: text,
    shortSummary: text,
    interests: text,
    writingStyle: text,
    memoryFacts: text,
    /** The business facts read from a website at sign-up (lib/website). */
    readSite: text,
    /** Practice mail written for a business from what its owner confirmed at sign-up (lib/practice). */
    practiceMail: text,
    threadSummary: text,
    category: text,
    /** A Clef decision model: the request names it by the id's last part. */
    labels: only(z.enum(['@cf/cloudflare/clef', '@cf/cloudflare/clef-flash'])),
    /** Must match the Vectorize indexes' dimensions. */
    embeddings: only(z.string().startsWith('@cf/')),
  })
  .strict();

/**
 * Cloudflare's per-account cap on each model's calls a minute, shared by every org, from
 * https://developers.cloudflare.com/workers-ai/platform/limits/ (a model that requires Workers
 * Paid gets 20, 50 on prepaid AI Gateway credits). Every model a task uses must have one.
 */
const ceilings = z.object({ accountPerMinute: z.record(z.string(), z.number().int().min(1)) });

export const parseAiModels = (raw: unknown, rawLimits: unknown = limits) => {
  const models = schema.parse(raw);
  const { accountPerMinute } = ceilings.parse(rawLimits);
  const uncapped = Object.values(models).filter((task) => !accountPerMinute[task.model]);
  if (uncapped.length)
    throw new Error(`No accountPerMinute in ai-limits.json for ${uncapped.map((t) => t.model)}`);
  return { models, accountPerMinute };
};
const { models: aiModels, accountPerMinute } = parseAiModels(config);
export { aiModels };

export type TextTask = Exclude<keyof typeof aiModels, 'labels' | 'embeddings'>;
/** A model task, or an AI call that names no model of ours. */
export type AiTask = keyof typeof aiModels | 'inboxSearch' | 'readFile';

/**
 * The AI Gateway options for one call. Every prompt holds one mailbox's mail, so the gateway never
 * caches it and keeps no log of it: its logs hold the prompt and reply, have no time limit, and
 * the binding can only turn them off whole
 * (https://developers.cloudflare.com/ai-gateway/observability/logging/). countModelCall logs
 * whose call it was instead.
 */
export const gatewayFor = (scope: AiScope, task: AiTask) => ({
  id: env.AI_GATEWAY_ID,
  skipCache: true,
  collectLog: false,
  // The gateway drops all of a call's metadata when any value is null (a mailbox off a business).
  metadata: Object.fromEntries(Object.entries(aiTags(scope, task)).filter(([, v]) => v !== null)),
});

/** Whose an AI call is, as the gateway's metadata and the log carry it. */
const aiTags = (scope: AiScope, task: AiTask) => ({
  org: scope.orgId,
  connection: scope.connectionId,
  user: scope.userId,
  task,
});

/** One log line for each AI call, never its text, so every one is attributable to its org and mailbox. */
export const logAiCall = (scope: AiScope, task: AiTask) =>
  console.info('[ai] call', aiTags(scope, task));

/**
 * Logs one call for `task` and counts it against its model's account ceiling (ai-limits.json), across every org and
 * isolate; `rateLimited` past it. A ceiling that can't be checked lets the call through, logged.
 */
export const countModelCall = async (task: keyof typeof aiModels, scope: AiScope) => {
  logAiCall(scope, task);
  const { model } = aiModels[task];
  const ceiling = { tokens: accountPerMinute[model]!, window: '1m' } as const;
  const key = `ratelimit:ai-account:${model}`;
  const result = await limitWithin(durableObjectStore, key, ceiling, RATE_LIMIT_TIMEOUT_MS).catch(
    (error: unknown) =>
      void logError('ai account ceiling unchecked', error, undefined, {
        path: key,
        id: scope.connectionId,
        org: scope.orgId,
        level: 'warn',
      }),
  );
  if (result?.success === false) throw new ReasonError('rateLimited');
};

/**
 * The AI SDK model for a task, through this env's AI Gateway, where logs, limits and keys live.
 * Each call it makes, every step of a tool loop included, counts against the model's ceiling.
 */
export const modelFor = (task: TextTask, scope: AiScope): LanguageModel => {
  const { model: id, reasoningEffort } = aiModels[task];
  const counted = () => countModelCall(task, scope);
  return wrapLanguageModel({
    model: createAI({ binding: env.AI, gateway: gatewayFor(scope, task) })(id, {
      ...(reasoningEffort !== undefined && { reasoningEffort }),
    }),
    middleware: {
      specificationVersion: 'v4',
      wrapGenerate: async ({ doGenerate }) => (await counted(), doGenerate()),
      wrapStream: async ({ doStream }) => (await counted(), doStream()),
    },
  });
};

/** A task's reply text, or null when the model gave none. */
export const aiText = async (
  task: TextTask,
  scope: AiScope,
  instructions: string,
  prompt: string,
) => (await generateText({ model: modelFor(task, scope), instructions, prompt })).text || null;
