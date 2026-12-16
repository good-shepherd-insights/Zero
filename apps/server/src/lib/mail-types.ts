/**
 * The kinds of mail a business can send, offered at signup. Each names its plan (limits and price,
 * lib/usage) and its sending provider; the client gets everything but the provider, so the UI
 * never names one. A new kind is one entry here.
 */
import type { MailProviderId } from './mail-providers';
import { SEND_PLANS } from './usage';

type PlanKey = keyof typeof SEND_PLANS;

export interface MailType {
  id: string;
  label: string;
  blurb: string;
  /** Inbox delivery, 1 to 5, and its word. Our labels, not measured placement. */
  delivery: { tier: number; label: string };
  plan: PlanKey;
  provider: MailProviderId;
  /** `same`: sends from the business's domain; `separate`: a second domain or a connected mailbox. */
  domainPolicy: 'same' | 'separate';
  /** Where its mail is sent from, as the signup card says it. */
  sendsFrom: string;
  /** The card's icon, by name. */
  icon: 'mail' | 'megaphone';
  /** There is a step to add its mailbox; false shows the type for information only. */
  addable: boolean;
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
    domainPolicy: 'same',
    sendsFrom: 'Your business address',
    icon: 'mail',
    addable: true,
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
    domainPolicy: 'separate',
    sendsFrom: 'A second domain, or Gmail or Outlook',
    icon: 'megaphone',
    // shortcut: no outreach mailbox step yet, and no plan allows its mailboxes; true once both exist.
    addable: false,
    unsubscribeLink: true,
  },
];
