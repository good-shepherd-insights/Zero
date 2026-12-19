import { describe, expect, it, vi } from 'vitest';
import config from './ai-models.json';

const run = vi.hoisted(() => vi.fn());
vi.mock('../env', () => ({ env: { OPENROUTER_API_KEY: 'test', AI: { run } } }));

const { parseAiModels, workersAiText } = await import('./ai-models');

describe('ai-models config', () => {
  it('rejects an unknown or missing task at load', () => {
    expect(() => parseAiModels({ ...config, typo: config.compose })).toThrow(/typo/);
    const { compose: _, ...missing } = config;
    expect(() => parseAiModels(missing)).toThrow(/compose/);
  });

  it('rejects a provider the task cannot be called through', () => {
    const labelsOnOpenRouter = { ...config, labels: { provider: 'openrouter', model: 'x/y' } };
    expect(() => parseAiModels(labelsOnOpenRouter)).toThrow(/labels/);
    const composeOnWorkers = { ...config, compose: config.threadSummary };
    expect(() => parseAiModels(composeOnWorkers)).toThrow(/compose/);
    const labelsNotClef = { ...config, labels: config.threadSummary };
    expect(() => parseAiModels(labelsNotClef)).toThrow(/labels/);
  });
});

describe('workersAiText', () => {
  const messages = [{ role: 'user' as const, content: 'Summarize' }];

  it('reads `response` from a chat model and the text from a model that returns it bare', async () => {
    run.mockResolvedValueOnce({ response: 'A short summary' }).mockResolvedValueOnce('Bare text');
    expect(await workersAiText('threadSummary', messages)).toBe('A short summary');
    expect(run).toHaveBeenCalledWith(config.threadSummary.model, { messages });
    expect(await workersAiText('threadSummary', messages)).toBe('Bare text');
  });

  it('gives null when the model answers with no text', async () => {
    run
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ response: 42 })
      .mockResolvedValueOnce(null);
    for (let i = 0; i < 3; i++) expect(await workersAiText('threadSummary', messages)).toBeNull();
  });
});
