import { WebsiteStep, TellStep } from './business-steps';
import { MailTypeStepPage } from './mail-type-step';
import { AccountsStep } from './accounts-step';
import { AddressStep } from './address-step';
import type { OnboardingStep } from './flow';
import { ThemeStep } from './theme-step';
import { ReadyStep } from './ready-step';
import { AiStep } from './ai-step';

/**
 * The sign-up flow, in order. A step is one entry plus its component; when() skips it. The
 * shell (back, progress, finish later) is the flow's, never a step's.
 */
export const STEPS: OnboardingStep[] = [
  { id: 'website', Component: WebsiteStep },
  { id: 'tell', when: ({ state }) => !state.website, Component: TellStep },
  { id: 'mail-type', when: ({ mailTypeCount }) => mailTypeCount > 1, Component: MailTypeStepPage },
  { id: 'address', when: ({ state }) => !!state.domain, Component: AddressStep },
  {
    id: 'accounts',
    when: ({ oauthProviders }) => oauthProviders.length > 0,
    Component: AccountsStep,
  },
  { id: 'ai', Component: AiStep },
  { id: 'theme', Component: ThemeStep },
  { id: 'ready', Component: ReadyStep },
];
