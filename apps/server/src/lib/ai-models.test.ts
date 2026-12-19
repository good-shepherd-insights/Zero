import { describe, expect, it, vi } from 'vitest';
import config from './ai-models.json';

vi.mock('../env', () => ({ env: {} }));

const { parseAiModels } = await import('./ai-models');

describe('ai-models config', () => {
  it('rejects an unknown or missing task at load', () => {
    expect(() => parseAiModels({ ...config, typo: config.compose })).toThrow(/typo/);
    const { compose: _, ...missing } = config;
    expect(() => parseAiModels(missing)).toThrow(/compose/);
  });

  it('takes Workers AI and gateway catalog ids, and rejects what Cloudflare cannot route', () => {
    expect(() => parseAiModels({ ...config, compose: 'anthropic/claude-opus-4.8' })).not.toThrow();
    expect(() => parseAiModels({ ...config, compose: 'gpt-4.1' })).toThrow(/compose/);
    expect(() => parseAiModels({ ...config, labels: config.threadSummary })).toThrow(/labels/);
    expect(() => parseAiModels({ ...config, embeddings: 'openai/text-embed' })).toThrow(
      /embeddings/,
    );
  });
});
