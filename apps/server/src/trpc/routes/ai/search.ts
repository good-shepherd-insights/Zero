import { searchAssistantSystemPrompt } from '../../../lib/prompts';
import { mailProvider } from '../../../lib/mail-providers';
import { modelFor } from '../../../lib/ai-models';
import { aiDriverProcedure } from '../../trpc';
import { generateObject } from 'ai';
import { z } from 'zod';

export const generateSearchQuery = aiDriverProcedure
  .input(z.object({ query: z.string() }))
  .mutation(async ({ input, ctx }) => {
    const {
      activeConnection: { providerId },
      aiScope,
    } = ctx;
    const systemPrompt = searchAssistantSystemPrompt(
      mailProvider(providerId).capabilities.searchSyntax,
    );

    const result = await generateObject({
      model: modelFor('searchQuery', aiScope),
      system: systemPrompt,
      prompt: input.query,
      schema: z.object({
        query: z.string(),
      }),
      output: 'object',
    });

    return result.object;
  });
