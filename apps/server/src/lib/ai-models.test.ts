import { describe, expect, it, vi } from 'vitest';
import config from './ai-models.json';

const run = vi.hoisted(() => vi.fn());
vi.mock('../env', () => ({ env: { OPENROUTER_API_KEY: 'test', AI: { run } } }));

const { modelFor, modelId, workersAiText } = await import('./ai-models');

describe('ai-models', () => {
  it('gives each task the model its config entry names', () => {
    expect(modelFor('compose').modelId).toBe(config.compose.model);
    expect(modelId('labels', 'workers-ai')).toBe(config.labels.model);
  });

  it('refuses a task whose provider the call cannot use', () => {
    expect(() => modelId('compose', 'workers-ai')).toThrow(/compose.*openrouter/);
    expect(() => modelFor('labels')).toThrow(/labels.*workers-ai/);
  });

  it('reads the reply text from a Workers AI chat model, null when it has none', async () => {
    run.mockResolvedValueOnce({ response: 'A short summary' }).mockResolvedValueOnce({});
    const messages = [{ role: 'user' as const, content: 'Summarize' }];
    expect(await workersAiText('threadSummary', messages)).toBe('A short summary');
    expect(run).toHaveBeenCalledWith(config.threadSummary.model, { messages });
    expect(await workersAiText('threadSummary', messages)).toBeNull();
  });
});
