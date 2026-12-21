import type { OnboardingState } from './flow';

/** "baysidecomfort.co", "https://www.Bayside.co/about" -> the bare host, or null. */
export const domainOf = (website: string) => {
  try {
    const url = new URL(
      /^https?:\/\//i.test(website.trim()) ? website.trim() : `https://${website.trim()}`,
    );
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    return host.includes('.') ? host : null;
  } catch {
    return null;
  }
};

/**
 * The domain sign-up gives a business address on: none when the mail types chosen don't include
 * the hosted one (e.g. outreach only). Unanswered counts as every type, as before the question.
 */
export const addressDomain = (state: OnboardingState) =>
  (state.mailboxSteps?.includes('hosted') ?? true) ? state.domain : undefined;
