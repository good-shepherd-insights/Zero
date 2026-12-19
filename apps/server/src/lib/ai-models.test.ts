import { describe, expect, it, vi } from 'vitest';
import config from './ai-models.json';
import limits from './ai-limits.json';

const run = vi.fn(async (..._args: unknown[]) => ({ response: 'hi' }));
vi.mock('../env', () => ({ env: { AI: { run }, AI_GATEWAY_ID: 'gw' } }));
const counted = vi.hoisted(() => ({ keys: [] as string[], full: false, down: false }));
vi.mock('./rate-limit-store', () => ({
  durableObjectStore: {},
  limitWithin: async (_store: unknown, key: string, { tokens }: { tokens: number }) => {
    if (counted.down) throw new Error('store down');
    counted.keys.push(`${key}@${tokens}`);
    return { success: !counted.full };
  },
}));

const logError = vi.hoisted(() => vi.fn());
vi.mock('./log-error', () => ({ logError }));

const { aiText, gatewayFor, parseAiModels } = await import('./ai-models');
const scope = { orgId: 'org-a', connectionId: 'mailbox-a', userId: 'user-a' };
const scout = '@cf/meta/llama-4-scout-17b-16e-instruct';

describe('ai-models config', () => {
  it('rejects an unknown or missing task at load', () => {
    expect(() => parseAiModels({ ...config, typo: config.compose })).toThrow(/typo/);
    const { compose: _, ...missing } = config;
    expect(() => parseAiModels(missing)).toThrow(/compose/);
  });

  it('takes Workers AI and gateway catalog ids, and rejects what Cloudflare cannot route', () => {
    const catalog = { model: 'anthropic/claude-opus-4.8' };
    const limits = { accountPerMinute: { 'anthropic/claude-opus-4.8': 200, [scout]: 300 } };
    expect(() =>
      parseAiModels({ ...config, compose: catalog }, withCeilings(limits)),
    ).not.toThrow();
    expect(() => parseAiModels({ ...config, compose: { model: 'gpt-4.1' } })).toThrow(/compose/);
    expect(() => parseAiModels({ ...config, labels: config.threadSummary })).toThrow(/labels/);
    expect(() => parseAiModels({ ...config, embeddings: { model: 'openai/text-embed' } })).toThrow(
      /embeddings/,
    );
  });

  it('refuses a model with no account ceiling, and an effort outside the enum', () => {
    expect(() => parseAiModels({ ...config, compose: { model: 'anthropic/x' } })).toThrow(
      /accountPerMinute.*anthropic\/x/,
    );
    expect(() =>
      parseAiModels({ ...config, compose: { ...config.compose, reasoningEffort: 'max' } }),
    ).toThrow(/compose/);
  });
});

/** ai-limits.json with `extra` ceilings added. */
const withCeilings = (extra: { accountPerMinute: Record<string, number> }) => ({
  accountPerMinute: { ...limits.accountPerMinute, ...extra.accountPerMinute },
});

describe('model calls', () => {
  it("send every call through the env's gateway, tagged with its scope and task, never cached", async () => {
    // The fake binding's reply isn't a model's; only what was sent is checked.
    await aiText('category', scope, [{ role: 'user', content: 'x' }]).catch(() => {});
    expect(run.mock.calls[0]?.[2]).toMatchObject({
      gateway: {
        id: 'gw',
        skipCache: true,
        metadata: { org: 'org-a', connection: 'mailbox-a', user: 'user-a', task: 'category' },
      },
    });
  });

  it('leave out a null tag, since one null makes the gateway drop all of them', () => {
    expect(gatewayFor({ ...scope, orgId: null }, 'category').metadata).toEqual({
      connection: 'mailbox-a',
      user: 'user-a',
      task: 'category',
    });
  });
});

describe('account ceilings', () => {
  it("count every model call against the model's own account key and ceiling", async () => {
    counted.keys.length = 0;
    await aiText('category', scope, [{ role: 'user', content: 'x' }]).catch(() => {});
    expect(counted.keys).toEqual([`ratelimit:ai-account:${scout}@300`]);
  });

  it('refuse the call before it reaches Cloudflare once the ceiling is spent', async () => {
    run.mockClear();
    counted.full = true;
    try {
      await expect(
        aiText('category', scope, [{ role: 'user', content: 'x' }]),
      ).rejects.toMatchObject({ reason: 'rateLimited' });
      expect(run).not.toHaveBeenCalled();
    } finally {
      counted.full = false;
    }
  });
});

describe('an unchecked ceiling', () => {
  it('lets the call through and logs the key, every time', async () => {
    logError.mockClear();
    counted.down = true;
    try {
      await aiText('category', scope, [{ role: 'user', content: 'x' }]).catch(() => {});
      await aiText('category', scope, [{ role: 'user', content: 'x' }]).catch(() => {});
      expect(logError).toHaveBeenCalledTimes(2);
      expect(logError).toHaveBeenLastCalledWith(
        'ai account ceiling unchecked',
        expect.objectContaining({ message: 'store down' }),
        undefined,
        expect.objectContaining({ path: `ratelimit:ai-account:${scout}`, org: 'org-a' }),
      );
    } finally {
      counted.down = false;
    }
  });
});

describe('reasoning effort', () => {
  it("sends each task's effort from ai-models.json, and none for a model without one", async () => {
    run.mockClear();
    await aiText('compose', scope, [{ role: 'user', content: 'x' }]).catch(() => {});
    await aiText('subject', scope, [{ role: 'user', content: 'x' }]).catch(() => {});
    await aiText('category', scope, [{ role: 'user', content: 'x' }]).catch(() => {});
    const [glm53, flash, scoutCall] = run.mock.calls.map((c) => c[1] as Record<string, unknown>);
    expect(glm53).toMatchObject({ reasoning_effort: config.compose.reasoningEffort });
    // null in the config: reasoning off, as glm-4.7-flash allows.
    expect(flash).toMatchObject({ chat_template_kwargs: { enable_thinking: false } });
    expect(scoutCall).not.toHaveProperty('reasoning_effort');
    expect(scoutCall).not.toHaveProperty('chat_template_kwargs');
  });
});
