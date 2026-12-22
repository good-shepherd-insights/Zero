import { readAiSettings, type AiSettings } from './schemas';

export const AI_WORKFLOWS = {
  draft: 'auto-draft-generation',
  vectors: 'message-vectorization',
  summary: 'thread-summary',
  labels: 'label-generation',
} as const;

/** Reads the `ai` block from stored user settings, field by field (readAiSettings). */
export function resolveAiSettings(stored: unknown): AiSettings {
  return readAiSettings((stored as { ai?: unknown } | null | undefined)?.ai);
}

export function isAiEnabled(settings: AiSettings): boolean {
  return !settings.disabled;
}

/** Whether thread summaries (background and on-open) may run. */
export function summariesEnabled(settings: AiSettings): boolean {
  return isAiEnabled(settings) && settings.summaries;
}

/**
 * Which workflows a live run executes, in dependency order (labels read the
 * summary). Returns null when AI is disabled or every background feature is off.
 */
export function planLiveRun(settings: AiSettings, options: { skipDraft?: boolean } = {}) {
  if (!isAiEnabled(settings)) return null;
  if (!settings.summaries && !settings.autoLabels && !settings.replyDrafts) return null;
  const draft = settings.replyDrafts && !options.skipDraft;
  const summary = settings.summaries || settings.autoLabels;
  const workflows: string[] = [];
  if (draft) workflows.push(AI_WORKFLOWS.draft);
  workflows.push(AI_WORKFLOWS.vectors);
  if (summary) workflows.push(AI_WORKFLOWS.summary);
  if (settings.autoLabels) workflows.push(AI_WORKFLOWS.labels);
  return { workflows, draft, summary };
}

/**
 * Web search (beta) bills the env's AI Gateway credits or a provider key stored on it, so it is on
 * only where AI_WEB_SEARCH is exactly "on".
 */
export const webSearchOn = (env: { AI_WEB_SEARCH?: string }) => env.AI_WEB_SEARCH === 'on';
