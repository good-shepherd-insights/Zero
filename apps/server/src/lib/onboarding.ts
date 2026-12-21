/**
 * The sign-up flow's options: on or off, where the AI switch starts, address suggestions, the
 * agent tool rows and the AI apps shown beside the brand. A deployment changes these in
 * onboarding.json, never in code.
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
    /** Shown before the domain change when the domain gets its mail elsewhere now. */
    /** Shown instead of Connect while connect can't take a domain that already gets mail. */
    mailElsewhere: z.string(),
    /** How long the facts read from a website may be. */
    facts: z.object({
      valueChars: z.number().int().positive(),
      quoteChars: z.number().int().positive(),
      pageNameChars: z.number().int().positive(),
      helpWords: z.number().int().positive(),
      topicsWords: z.number().int().positive(),
    }),
    addressSuggestions: z.array(z.string().regex(/^[a-z0-9._-]+$/)),
    /** A row shows only when one of its chat tools is enabled (chat.json). */
    agentTools: z.array(
      z.object({
        id: z.string(),
        icon: z.enum(['pen', 'list', 'tag', 'search', 'archive', 'globe', 'send']),
        title: z.string(),
        hint: z.string(),
        tools: z.array(z.string()).min(1),
      }),
    ),
    aiApps: z.array(
      z.object({ id: z.string(), name: z.string(), logo: z.string().startsWith('/') }),
    ),
  })
  .parse(config);
