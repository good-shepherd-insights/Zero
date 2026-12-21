/**
 * The AI system prompts: defaults live in code and are built on every call, so a better
 * default reaches every mailbox at once. A mailbox's own prompt is stored only when its
 * owner saves one that differs from the default; saving the default (or nothing) removes it.
 */
import { ReSummarizeThread, SummarizeThread } from './brain.fallback.prompts';
import { StyledEmailAssistantSystemPrompt } from './prompts';
import { EPrompts } from '../types';
import { env } from '../env';

const DEFAULTS: Record<EPrompts, () => string> = {
  [EPrompts.ReSummarizeThread]: () => ReSummarizeThread,
  [EPrompts.SummarizeThread]: () => SummarizeThread,
  [EPrompts.Compose]: StyledEmailAssistantSystemPrompt,
};

// shortcut: a new key, so the full copies the old code froze per mailbox are no longer read;
// they stay in KV untouched until someone deletes them.
const overrideKey = (connectionId: string, type: EPrompts) => `${connectionId}:prompt:${type}`;

const override = (connectionId: string, type: EPrompts) =>
  env.prompts_storage.get(overrideKey(connectionId, type));

/** The prompt the AI uses for this mailbox. */
export const getPrompt = async (connectionId: string, type: EPrompts) =>
  (await override(connectionId, type)) || DEFAULTS[type]();

/** Every prompt with its default, for the prompts editor. */
export const promptSettings = async (connectionId: string) =>
  Object.fromEntries(
    await Promise.all(
      Object.values(EPrompts).map(async (type) => {
        const custom = await override(connectionId, type);
        const fallback = DEFAULTS[type]();
        return [type, { value: custom || fallback, default: fallback, custom: !!custom }];
      }),
    ),
  ) as Record<EPrompts, { value: string; default: string; custom: boolean }>;

/** Drops every prompt of a removed mailbox. */
export const clearPrompts = (connectionId: string) =>
  Promise.all(
    Object.values(EPrompts).map((type) =>
      env.prompts_storage.delete(overrideKey(connectionId, type)),
    ),
  );

/** Stores the owner's prompt, or removes it when it is blank or the default. */
export const savePrompt = async (connectionId: string, type: EPrompts, content: string) => {
  const key = overrideKey(connectionId, type);
  if (!content.trim() || content.trim() === DEFAULTS[type]().trim())
    await env.prompts_storage.delete(key);
  else await env.prompts_storage.put(key, content);
};
