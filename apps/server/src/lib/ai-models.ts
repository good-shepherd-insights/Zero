import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModel } from 'ai';
import config from './ai-models.json';
import { brand } from './brand';
import { env } from '../env';
import { z } from 'zod';

/**
 * Which provider and model each AI task uses. ai-models.json is checked at startup like
 * brand.json: an unknown or missing task, or a provider a task's call can't use, fails at load.
 * Every task has its own key, even when two share a model, so changing one never moves another.
 */
const model = z.string().min(1);
/** Tasks called through the AI SDK; a new SDK provider joins this union. */
const sdk = z.object({ provider: z.literal('openrouter'), model });
/** Tasks called with `env.AI.run`. */
const workersAi = z.object({ provider: z.literal('workers-ai'), model: model.startsWith('@cf/') });

const schema = z
  .object({
    compose: sdk,
    subject: sdk,
    voice: sdk,
    searchQuery: sdk,
    webSearch: sdk,
    shortSummary: sdk,
    interests: sdk,
    writingStyle: sdk,
    /** Sent to Keiki, which runs the account assistant. */
    assistant: z.object({ provider: z.literal('keiki'), model }),
    messageSummary: workersAi,
    threadSummary: workersAi,
    category: workersAi,
    /** A Clef decision model: the request names it by the id's last part. */
    labels: workersAi.extend({
      model: z.enum(['@cf/cloudflare/clef', '@cf/cloudflare/clef-flash']),
    }),
    embeddings: workersAi,
  })
  .strict();

export const parseAiModels = (raw: unknown) => schema.parse(raw);
export const aiModels = parseAiModels(config);

type Models = typeof aiModels;
type TasksOf<P> = {
  [K in keyof Models]: Models[K]['provider'] extends P ? K : never;
}[keyof Models];
export type SdkTask = TasksOf<z.infer<typeof sdk>['provider']>;
export type WorkersAiTask = TasksOf<'workers-ai'>;

/**
 * Uses the dedicated OpenRouter provider rather than `@ai-sdk/openai` with a custom baseURL: the
 * OpenAI provider treats any model id starting with "o" (including "openai/...") as a reasoning
 * model and forces strict tool schemas, which rejects tools with optional nested fields.
 */
const sdkProviders: Record<Models[SdkTask]['provider'], (id: string) => LanguageModel> = {
  openrouter: (id) => {
    if (!env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is not set');
    return createOpenRouter({
      apiKey: env.OPENROUTER_API_KEY,
      compatibility: 'strict',
      headers: { 'HTTP-Referer': env.VITE_PUBLIC_APP_URL || brand.url, 'X-Title': brand.name },
    }).chat(id);
  },
};

/** The AI SDK model for a task. */
export const modelFor = (task: SdkTask): LanguageModel => {
  const { provider, model } = aiModels[task];
  return sdkProviders[provider](model);
};

/** A Workers AI chat completion for a task: the reply text, or null when the model gave none. */
export const workersAiText = async (
  task: WorkersAiTask,
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
) => {
  // The model comes from config, so its output shape isn't known here: some models answer with
  // the text itself, chat models with `{ response }`.
  const out: unknown = await env.AI.run(aiModels[task].model, { messages });
  if (typeof out === 'string') return out;
  const text = out && typeof out === 'object' && 'response' in out ? out.response : null;
  return typeof text === 'string' ? text : null;
};
