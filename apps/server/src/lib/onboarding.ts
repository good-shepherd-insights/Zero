/**
 * The sign-up flow's options: on or off, where the AI switch starts, address suggestions, the
 * agent tool rows and the AI apps shown beside the brand. Words live in the app's messages. A
 * deployment changes these in onboarding.json, never in code.
 */
import config from './onboarding.json';
import { z } from 'zod';

export const onboardingConfig = z
  .object({
    /** Off sends new accounts to Settings › Connections as upstream does. */
    enabled: z.boolean(),
    aiStartsOn: z.boolean(),
    /** How long reading the website's other pages may take, after its homepage. */
    readSeconds: z.number().int().min(1).max(60),
    /** How long the facts read from a website may be. */
    facts: z.object({
      valueChars: z.number().int().positive(),
      quoteChars: z.number().int().positive(),
      pageNameChars: z.number().int().positive(),
      helpWords: z.number().int().positive(),
      topicsWords: z.number().int().positive(),
    }),
    addressSuggestions: z.array(z.string().regex(/^[a-z0-9._-]+$/)),
    /**
     * A row shows only when one of its chat tools is enabled (chat.json). Its words are the
     * signup.ai.tools.<id> messages, so an id needs those before it can be listed here.
     */
    agentTools: z.array(
      z.object({
        id: z.enum(['draft', 'summarize', 'label', 'search', 'clear', 'lookup', 'send']),
        icon: z.enum(['pen', 'list', 'tag', 'search', 'archive', 'globe', 'send']),
        tools: z.array(z.string()).min(1),
      }),
    ),
    aiApps: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        logo: z.string().startsWith('/'),
        // A one-colour mark, drawn in the text colour so it shows in light and dark.
        mono: z.boolean().optional(),
      }),
    ),
  })
  .parse(config);
