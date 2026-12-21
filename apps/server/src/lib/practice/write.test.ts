import { beforeEach, describe, expect, it, vi } from 'vitest';
import { practiceConfig } from './practice';

const ai = vi.hoisted(() => ({ enabled: true, reply: vi.fn<() => Promise<string | null>>() }));
vi.mock('../ai-access', () => ({ isAiEnabledForUser: async () => ai.enabled }));
vi.mock('../ai-models', () => ({ aiText: () => ai.reply() }));
vi.mock('../log-error', () => ({ logError: () => {} }));
const { writeLetters } = await import('./write');

const scope = { orgId: null, connectionId: 'c1', userId: 'u1' };
const letters = practiceConfig.messages.map((_, i) => ({
  from: `Sam ${i}.`,
  subject: 's',
  body: 'b',
}));

describe('writeLetters', () => {
  beforeEach(() => {
    ai.enabled = true;
    ai.reply.mockReset().mockResolvedValue(JSON.stringify({ letters }));
  });

  it('writes letters from the facts', async () => {
    expect(await writeLetters(scope, { name: 'Shop' })).toEqual(letters);
  });

  it('asks no model without facts or with AI off', async () => {
    expect(await writeLetters(scope, {})).toBeUndefined();
    ai.enabled = false;
    expect(await writeLetters(scope, { name: 'Shop' })).toBeUndefined();
    expect(ai.reply).not.toHaveBeenCalled();
  });

  it('falls back to the config copy when the call fails', async () => {
    ai.reply.mockRejectedValue(new Error('down'));
    expect(await writeLetters(scope, { name: 'Shop' })).toBeUndefined();
  });
});
