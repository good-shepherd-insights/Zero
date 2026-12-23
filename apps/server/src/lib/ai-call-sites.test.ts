// Every place the server calls Cloudflare AI, and how it says whose call it is. A new call site
// fails here until it is added to SITES with its scope, so no AI call goes unattributed.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { join, relative } from 'node:path';

const ROOT = join(__dirname, '..');
const CALL =
  /modelFor\(|aiText\(|AI\.run\(|webSearchTool\(|createAIWebSearch\(|\.aiSearch\(|AI\.toMarkdown\(/;

/**
 * How each call carries its scope:
 * - model: modelFor/aiText with a scope argument (gateway metadata and the ceiling, in ai-models)
 * - run: env.AI.run with gatewayFor(scope, ...), counted by countModelCall just before
 * - logged: a call the gateway can't tag, with logAiCall(scope, ...) beside it
 */
type How = 'model' | 'run' | 'logged';
const SITES: [file: string, how: How, count: number][] = [
  ['lib/ai-models.ts', 'model', 1],
  ['lib/analyze/interests.ts', 'model', 1],
  ['lib/chat-attachments.ts', 'logged', 1],
  ['lib/memory/facts.ts', 'model', 1],
  ['lib/practice/write.ts', 'model', 1],
  ['lib/thread-short-summary.ts', 'model', 1],
  ['pipelines.effect.ts', 'run', 1],
  ['routes/agent/index.ts', 'model', 2],
  ['routes/agent/index.ts', 'logged', 1],
  ['routes/agent/tools.ts', 'model', 1],
  ['routes/agent/tools.ts', 'logged', 1],
  ['routes/ai.ts', 'model', 1],
  ['services/writing-style-service.ts', 'model', 1],
  ['thread-workflow-utils/workflow-functions.ts', 'model', 2],
  ['thread-workflow-utils/workflow-functions.ts', 'run', 1],
  ['trpc/routes/ai/compose.ts', 'model', 2],
  ['trpc/routes/onboarding.ts', 'model', 1],
  ['trpc/routes/ai/search.ts', 'model', 1],
  ['trpc/routes/ai/webSearch.ts', 'model', 1],
  ['trpc/routes/ai/webSearch.ts', 'logged', 1],
];

const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : sources(path);
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [path] : [];
  });

/** Each AI call in the source, classed by how it carries scope, or 'none'. */
const found = sources(ROOT).flatMap((path) => {
  const lines = readFileSync(path, 'utf8').split('\n');
  const file = relative(ROOT, path);
  return lines.flatMap((line, i) => {
    if (!CALL.test(line) || /^\s*(\*|\/\/)/.test(line) || /const (modelFor|aiText) =/.test(line))
      return [];
    const before = lines.slice(Math.max(0, i - 3), i).join('\n');
    const call = lines.slice(i, i + 7).join('\n');
    const how: How | 'none' =
      /(modelFor|aiText)\('\w+', [^,)\s][^,)]*[,)]|modelFor\(task, scope\)/.test(line)
        ? 'model'
        : /AI\.run\(/.test(line) && /gatewayFor\(/.test(call) && /countModelCall\(/.test(before)
          ? 'run'
          : /logAiCall\(/.test(before + call)
            ? 'logged'
            : 'none';
    return [{ file, how, line: i + 1 }];
  });
});

describe('AI call sites', () => {
  it('each carries its scope', () => {
    expect(found.filter((site) => site.how === 'none')).toEqual([]);
  });

  it.each(SITES)('%s: %s × %i', (file, how, count) => {
    expect(found.filter((site) => site.file === file && site.how === how)).toHaveLength(count);
  });

  it('puts no system message in messages, which ai 7 rejects: system text goes in instructions', () => {
    const system = sources(ROOT).filter((path) =>
      /role: 'system'/.test(readFileSync(path, 'utf8')),
    );
    expect(system.map((path) => relative(ROOT, path))).toEqual([]);
  });

  it('has no site outside the table', () => {
    expect(found).toHaveLength(SITES.reduce((n, [, , count]) => n + count, 0));
  });
});
