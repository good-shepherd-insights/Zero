import { describe, expect, it, vi } from 'vitest';

const aiText = vi.fn();
vi.mock('../ai-models', () => ({ aiText }));
const { extractFacts, factsConfig } = await import('./facts');
const scope = { orgId: null, connectionId: 'box-a', userId: 'u' };

describe('extractFacts', () => {
  it('keeps well-formed facts up to the cap, and treats bad output as none', async () => {
    const many = Array.from({ length: factsConfig.perThread + 2 }, (_, i) => ({
      key: `k${i}`,
      fact: 'f',
    }));
    aiText.mockResolvedValueOnce(`Sure:\n${JSON.stringify(many)}`);
    expect(await extractFacts(scope, '<thread/>')).toHaveLength(factsConfig.perThread);
    aiText.mockResolvedValueOnce('[{"key": 1}]');
    expect(await extractFacts(scope, '<thread/>')).toEqual([]);
    aiText.mockResolvedValueOnce('[not json]');
    expect(await extractFacts(scope, '<thread/>')).toEqual([]);
    aiText.mockResolvedValueOnce(null);
    expect(await extractFacts(scope, '<thread/>')).toEqual([]);
    expect(aiText).toHaveBeenLastCalledWith('memoryFacts', scope, expect.any(Array));
  });
});
