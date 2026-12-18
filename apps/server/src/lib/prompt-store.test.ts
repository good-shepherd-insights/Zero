import { beforeEach, describe, expect, it, vi } from 'vitest';

const kv = new Map<string, string>();
vi.mock('../env', () => ({
  env: {
    prompts_storage: {
      get: async (key: string) => kv.get(key) ?? null,
      put: async (key: string, value: string) => void kv.set(key, value),
      delete: async (key: string) => void kv.delete(key),
    },
  },
}));

const { getPrompt, promptSettings, savePrompt } = await import('./prompt-store');
const { EPrompts } = await import('../types');
const { SummarizeThread } = await import('./brain.fallback.prompts');

describe('prompt store', () => {
  beforeEach(() => kv.clear());

  it('serves the code default without storing a copy', async () => {
    expect(await getPrompt('c1', EPrompts.SummarizeThread)).toBe(SummarizeThread);
    expect(kv.size).toBe(0);
  });

  it("keeps an owner's own prompt, and drops it when they save the default or nothing", async () => {
    await savePrompt('c1', EPrompts.SummarizeThread, 'Be brief.');
    expect(await getPrompt('c1', EPrompts.SummarizeThread)).toBe('Be brief.');
    expect(await getPrompt('c2', EPrompts.SummarizeThread)).toBe(SummarizeThread);
    expect((await promptSettings('c1'))[EPrompts.SummarizeThread]).toEqual({
      value: 'Be brief.',
      default: SummarizeThread,
      custom: true,
    });

    await savePrompt('c1', EPrompts.SummarizeThread, `  ${SummarizeThread}\n`);
    expect(kv.size).toBe(0);
    await savePrompt('c1', EPrompts.SummarizeThread, 'Again.');
    await savePrompt('c1', EPrompts.SummarizeThread, '   ');
    expect(kv.size).toBe(0);
  });
});
