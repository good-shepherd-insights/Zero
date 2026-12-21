import { beforeEach, describe, expect, it, vi } from 'vitest';
import { practiceConfig } from './practice';

const ai = vi.hoisted(() => ({
  enabled: true,
  reply: vi.fn<(...args: unknown[]) => Promise<string | null>>(),
}));
vi.mock('../ai-access', () => ({ isAiEnabledForUser: async () => ai.enabled }));
vi.mock('../ai-models', () => ({ aiText: (...args: unknown[]) => ai.reply(...args) }));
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

  it('writes letters from the facts with the practiceMail model, in the mailbox scope', async () => {
    expect(await writeLetters(scope, { name: 'Shop' })).toEqual(letters);
    expect(ai.reply).toHaveBeenCalledWith(
      'practiceMail',
      scope,
      expect.stringContaining(`${letters.length} short practice emails`),
      'Business: Shop',
    );
  });

  it('falls back to the config copy when the reply does not fit', async () => {
    ai.reply.mockResolvedValue(JSON.stringify({ letters: letters.slice(1) }));
    expect(await writeLetters(scope, { name: 'Shop' })).toBeUndefined();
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
