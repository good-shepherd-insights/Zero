import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModel } from 'ai';
import config from './ai-models.json';
import { brand } from './brand';
import { env } from '../env';
import { z } from 'zod';

/**
 * Which provider and model each AI task uses. ai-models.json is checked at startup, so a
 * deployment changes models without code. Every task has its own key, even when two share a
 * model, so changing one never moves another.
 */
const providers = ['openrouter', 'workers-ai', 'keiki'] as const;
type ProviderId = (typeof providers)[number];

const models = z
  .record(z.object({ provider: z.enum(providers), model: z.string().min(1) }))
  .parse(config) as Record<keyof typeof config, { provider: ProviderId; model: string }>;

export type AiTask = keyof typeof models;

/**
 * Uses the dedicated OpenRouter provider rather than `@ai-sdk/openai` with a custom baseURL: the
 * OpenAI provider treats any model id starting with "o" (including "openai/...") as a reasoning
 * model and forces strict tool schemas, which rejects tools with optional nested fields.
 */
const openrouter = (model: string) => {
  if (!env.OPENROUTER_API_KEY) throw new Error('OPENROUTER_API_KEY is not set');
  return createOpenRouter({
    apiKey: env.OPENROUTER_API_KEY,
    compatibility: 'strict',
    headers: { 'HTTP-Referer': env.VITE_PUBLIC_APP_URL || brand.url, 'X-Title': brand.name },
  }).chat(model);
};

/** Providers the AI SDK calls directly. Workers AI and Keiki are called through their own APIs. */
const sdkProviders: Partial<Record<ProviderId, (model: string) => LanguageModel>> = {
  openrouter,
};

/** The model id a task runs on, for a call that must go through `provider`. */
export const modelId = (task: AiTask, provider: ProviderId) => {
  const entry = models[task];
  if (entry.provider !== provider)
    throw new Error(
      `AI task "${task}" is set to ${entry.provider}, but this call needs ${provider}`,
    );
  return entry.model;
};

/** The AI SDK model for a task. */
export const modelFor = (task: AiTask): LanguageModel => {
  const { provider, model } = models[task];
  const create = sdkProviders[provider];
  if (!create) throw new Error(`AI task "${task}" uses ${provider}, which the AI SDK can't call`);
  return create(model);
};

/** The Workers AI model a task runs on, typed for `env.AI.run`. */
export const workersAiModel = (task: AiTask) => modelId(task, 'workers-ai') as keyof AiModels;

/** A Workers AI chat completion for a task: the reply text, or null when the model gave none. */
export const workersAiText = async (
  task: AiTask,
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[],
) => {
  // The output's type depends on the configured model, so read only the field a chat model fills.
  const out = (await env.AI.run(workersAiModel(task), { messages } as never)) as unknown;
  const text = typeof out === 'string' ? out : (out as { response?: unknown } | null)?.response;
  return typeof text === 'string' ? text : null;
};
