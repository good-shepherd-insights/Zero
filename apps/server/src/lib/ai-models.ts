import { generateText, type LanguageModel, type ModelMessage } from 'ai';
import { createAI } from 'agents/models/ai-sdk';
import config from './ai-models.json';
import { env } from '../env';
import { z } from 'zod';

/**
 * Which model each AI task uses. ai-models.json is checked at startup like brand.json: an unknown
 * or missing task, or a model id Cloudflare can't route, fails at load. Every task has its own key,
 * even when two share a model, so changing one never moves another.
 */
/** A Workers AI model (`@cf/...`), an AI Gateway catalog model (`anthropic/...`) or a dynamic route. */
const model = z.templateLiteral([z.string().min(1), '/', z.string().min(1)]);
const workersAi = z.string().startsWith('@cf/');

const schema = z
  .object({
    compose: model,
    subject: model,
    voice: model,
    assistant: model,
    searchQuery: model,
    webSearch: model,
    shortSummary: model,
    interests: model,
    writingStyle: model,
    messageSummary: model,
    threadSummary: model,
    category: model,
    /** A Clef decision model: the request names it by the id's last part. */
    labels: z.enum(['@cf/cloudflare/clef', '@cf/cloudflare/clef-flash']),
    /** Must match the Vectorize indexes' dimensions. */
    embeddings: workersAi,
  })
  .strict();

export const parseAiModels = (raw: unknown) => schema.parse(raw);
export const aiModels = parseAiModels(config);

export type TextTask = Exclude<keyof typeof aiModels, 'labels' | 'embeddings'>;

/** The AI SDK model for a task, through this env's AI Gateway, where logs, limits and keys live. */
export const modelFor = (task: TextTask): LanguageModel =>
  createAI({ binding: env.AI, id: env.AI_GATEWAY_ID })(aiModels[task]);

/** A task's reply text, or null when the model gave none. */
export const aiText = async (task: TextTask, messages: ModelMessage[]) =>
  (await generateText({ model: modelFor(task), messages })).text || null;
