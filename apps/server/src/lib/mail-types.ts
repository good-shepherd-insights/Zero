/**
 * The kinds of mail a business can send, offered at signup. Each names its plan (an id in the plan
 * catalog, lib/usage/plans) and its sending provider; the client gets everything but the provider, so the UI
 * never names one. A new kind is one entry here.
 */
import type { MailProviderId } from './mail-providers/ids';

interface MailType {
  id: string;
  label: string;
  blurb: string;
  /** Inbox delivery, 1 to 5, and its word. Our labels, not measured placement. */
  delivery: { tier: number; label: string };
  /** Its plan's id in the plan catalog. */
  plan: string;
  provider: MailProviderId;
  /** Where its mail is sent from, as the signup card says it. */
  sendsFrom: string;
  /** The card's icon, by name. */
  icon: 'mail' | 'megaphone';
  /** An unsubscribe link is added to every send. */
  unsubscribeLink: boolean;
  notFor?: string;
}

export const MAIL_TYPES: readonly MailType[] = [
  {
    id: 'business',
    label: 'Business email',
    blurb:
      'One-to-one mail your customers expect: replies, quotes, invoices, appointment reminders.',
    delivery: { tier: 5, label: 'Best' },
    plan: 'free',
    provider: 'cloudflare',
    sendsFrom: 'Your business address',
    icon: 'mail',
    unsubscribeLink: false,
    notFor: 'Newsletters or cold outreach',
  },
  {
    id: 'outreach',
    label: 'Marketing and outreach',
    blurb:
      'One-to-many mail: newsletters, seasonal offers, and outreach to new customers, with pacing built in.',
    delivery: { tier: 3, label: 'Good' },
    plan: 'outreach',
    provider: 'aiinbx',
    sendsFrom: 'A second domain, or Gmail or Outlook',
    icon: 'megaphone',
    unsubscribeLink: true,
  },
];
