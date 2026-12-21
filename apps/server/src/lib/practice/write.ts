import {
  factsPrompt,
  letterInstructions,
  parseLetters,
  practiceConfig,
  type BusinessFacts,
} from './practice';
import { isAiEnabledForUser } from '../ai-access';
import type { AiScope } from '../ai/scope';
import { logError } from '../log-error';
import { aiText } from '../ai-models';

/**
 * Practice letters written for this business by the practiceMail model, or none: without facts,
 * with the owner's AI off, or when the call or its reply fails (the config's copy is used then).
 */
export const writeLetters = async (scope: AiScope, facts: BusinessFacts) => {
  const prompt = factsPrompt(facts);
  if (!prompt || !(await isAiEnabledForUser(scope.userId))) return undefined;
  try {
    const instructions = letterInstructions(practiceConfig.messages.length);
    return parseLetters(await aiText('practiceMail', scope, instructions, prompt));
  } catch (error) {
    logError('hosted-mail practice letters', error, undefined, { level: 'warn' });
    return undefined;
  }
};
