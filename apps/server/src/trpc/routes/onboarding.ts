import { described, instructions, numbered, parseAnswer, proven } from '../../lib/website/facts';
import { createRateLimiterMiddleware, privateProcedure, router } from '../trpc';
import { otherMailHost } from '../../lib/cloudflare-mail/domains';
import { onboardingConfig } from '../../lib/onboarding';
import { ReasonError } from '../../lib/error-reasons';
import { lookupMx } from '../../lib/imap/discovery';
import { webSearchOn } from '../../lib/ai-settings';
import { domainSchema } from '../../lib/schemas';
import { aiText } from '../../lib/ai-models';
import chat from '../../lib/chat.json';
import { env } from '../../env';
import { z } from 'zod';

/** Chat tools the agent really has: web search also needs AI_WEB_SEARCH. */
const enabled = (tool: string) =>
  chat.tools.includes(tool) && (tool !== 'webSearch' || webSearchOn(env));

const website = z.object({ website: domainSchema });

/** The reader worker's answer; a site it cannot open, or no reader, is one refusal. */
const read = async <T>(call: (reader: NonNullable<typeof env.READER>) => Promise<T>) => {
  if (!env.READER) throw new ReasonError('websiteUnreadable');
  return call(env.READER).catch((cause: unknown) => {
    throw new ReasonError('websiteUnreadable', { cause });
  });
};
const reading = privateProcedure.use(createRateLimiterMiddleware('website-read')).input(website);

export const onboardingRouter = router({
  config: privateProcedure.query(() => ({
    ...onboardingConfig,
    /** Off without a browser: the flow asks about the business instead of reading its site. */
    readsWebsites: !!env.READER,
    agentTools: onboardingConfig.agentTools
      .filter((row) => row.tools.some(enabled))
      .map(({ tools: _tools, ...row }) => row),
  })),

  /** The website's homepage as a picture, its colours and logo. */
  look: reading.mutation(({ input }) => read((reader) => reader.look(input.website))),

  /** What the website says about the business, each fact with the page and words it came from. */
  learn: reading.mutation(async ({ input, ctx }) => {
    const pages = await read((reader) => reader.pages(input.website, onboardingConfig.readSeconds));
    // No mailbox exists yet at sign-up: the gateway's logs tag the call with this in its place.
    const scope = { orgId: null, connectionId: 'sign-up', userId: ctx.sessionUser.id };
    const answer = parseAnswer(await aiText('readSite', scope, instructions, numbered(pages)));
    return { facts: proven(pages, answer), described: described(pages, answer) };
  }),

  /** Another provider's mail server the domain uses now, or null: switching takes its mail. */
  mailCheck: privateProcedure
    .use(createRateLimiterMiddleware('mail-check'))
    .input(z.object({ domain: domainSchema }))
    .query(async ({ input }) => ({
      provider: otherMailHost((await lookupMx(input.domain, fetch)).map((record) => record.host)),
    })),
});
