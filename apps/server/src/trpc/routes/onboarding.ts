import { onboardingConfig } from '../../lib/onboarding';
import { webSearchOn } from '../../lib/ai-settings';
import { privateProcedure, router } from '../trpc';
import chat from '../../lib/chat.json';
import { env } from '../../env';

/** Chat tools the agent really has: web search also needs AI_WEB_SEARCH. */
const enabled = (tool: string) =>
  chat.tools.includes(tool) && (tool !== 'webSearch' || webSearchOn(env));

export const onboardingRouter = router({
  config: privateProcedure.query(() => ({
    ...onboardingConfig,
    agentTools: onboardingConfig.agentTools
      .filter((row) => row.tools.some(enabled))
      .map(({ tools: _tools, ...row }) => row),
  })),
});
