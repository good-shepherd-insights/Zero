import { webSearchOn } from '../../../lib/ai-settings';
import { ReasonError } from '../../../lib/error-reasons';
import { createAIWebSearch } from 'agents/websearch';
import { logAiCall, modelFor } from '../../../lib/ai-models';
import { aiDriverProcedure } from '../../trpc';
import { env } from '../../../env';
import { generateText } from 'ai';
import { z } from 'zod';

export const webSearch = aiDriverProcedure
  .input(z.object({ query: z.string() }))
  .mutation(async ({ input, ctx }) => {
    if (!webSearchOn(env)) throw new ReasonError('webSearchOff');
    logAiCall(ctx.aiScope, 'webSearch');
    const { items } = await createAIWebSearch({
      binding: env.AI,
      gateway: env.AI_GATEWAY_ID,
    }).search({ query: input.query, limit: 5 });
    const context = items
      .map((r, i) => `[${i + 1}] ${r.title} (${r.url})\n${r.description ?? ''}`)
      .join('\n\n');
    const { text } = await generateText({
      model: modelFor('webSearch', ctx.aiScope),
      system:
        'Answer the question using only the web search results provided. Be precise and concise. NEVER include sources or source references. NEVER use markdown formatting.',
      prompt: `Question: ${input.query}\n\nSearch results:\n${context || '(no results)'}`,
      maxOutputTokens: 1024,
    });
    const sources = items.map((r, i) => ({
      id: String(i + 1),
      sourceType: 'url' as const,
      url: r.url,
      title: r.title,
    }));
    return { text, sources };
  });
