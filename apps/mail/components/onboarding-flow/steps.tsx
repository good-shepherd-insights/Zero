import { WebsiteStep, TellStep } from './business-steps';
import { MailTypeStepPage } from './mail-type-step';
import { OutreachStep } from './outreach-step';
import { AccountsStep } from './accounts-step';
import { ReadingStep } from './reading-step';
import { LearnedStep } from './learned-step';
import { AddressStep } from './address-step';
import type { OnboardingStep } from './flow';
import { addressDomain } from './domain-of';
import { ThemeStep } from './theme-step';
import { ReadyStep } from './ready-step';
import { AiStep } from './ai-step';

/**
 * The sign-up flow, in order. A step is one entry plus its component; when() skips it. The
 * shell (back, progress, finish later) is the flow's, never a step's.
 */
export const STEPS: OnboardingStep[] = [
  { id: 'website', Component: WebsiteStep },
  {
    id: 'reading',
    when: ({ state, config }) => !!state.website && config.readsWebsites,
    Component: ReadingStep,
  },
  { id: 'learned', when: ({ state }) => !!state.found && !state.unread, Component: LearnedStep },
  // Asked when there is no website to read, or it could not be read.
  {
    id: 'tell',
    when: ({ state, config }) => !state.website || !config.readsWebsites || !!state.unread,
    Component: TellStep,
  },
  { id: 'mail-type', when: ({ mailTypeCount }) => mailTypeCount > 1, Component: MailTypeStepPage },
  // Mailbox steps follow the chosen mail types (all of them if none was asked).
  {
    id: 'address',
    when: ({ state }) => !!addressDomain(state),
    Component: AddressStep,
  },
  {
    id: 'outreach',
    when: ({ state }) => !!state.mailboxSteps?.includes('domain-connect'),
    Component: OutreachStep,
  },
  {
    id: 'accounts',
    when: ({ oauthProviders }) => oauthProviders.length > 0,
    Component: AccountsStep,
  },
  { id: 'ai', Component: AiStep },
  { id: 'theme', Component: ThemeStep },
  { id: 'ready', Component: ReadyStep },
];
