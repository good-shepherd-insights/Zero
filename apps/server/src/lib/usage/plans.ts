/**
 * Sending plans: monthly price, limits and mailbox allowances, by plan id (its name is the client's
 * plans.<id> message). They come from a `PlanCatalog`; the one in use is send-plans.json, checked
 * at startup. A catalog kept elsewhere (KV, a database, a billing service) implements the same
 * interface.
 */
import { MAIL_PROVIDER_IDS, type MailProviderId } from '../mail-providers/ids';
import sendPlans from './send-plans.json';
import type { SendUsage } from '.';
import { z } from 'zod';

/** A plan's mailbox allowance for one provider: a count, or no limit. */
export const UNLIMITED = 'unlimited' as const;
type Allowance = number | typeof UNLIMITED;

const count = z.number().int().min(0);

const planSchema = z.object({
  /** Precedence: where several plans apply, the highest rank wins. Unique across the catalog. */
  rank: count,
  price: z.object({ amount: z.number().min(0), currency: z.string().length(3) }),
  /** Sold only for this provider's mailboxes: it stops renewing when the last one is removed. */
  addOnFor: z.enum(MAIL_PROVIDER_IDS).optional(),
  /** Recipients per UTC day and per calendar month. */
  daily: count,
  monthly: count,
  /** Addresses each hosted mailbox may have, its main one included. */
  addresses: z.number().int().min(1),
  /** Attachment pages each mailbox may turn into text a month. */
  attachmentPages: count,
  /**
   * AI work a minute for the holder's mailboxes together: each chat turn, AI request and mail
   * workflow run counts one. Cloudflare's own caps are per account, shared by every holder
   * (https://developers.cloudflare.com/workers-ai/platform/limits/,
   * https://developers.cloudflare.com/ai-gateway/reference/limits/).
   */
  aiPerMinute: z.number().int().min(1),
  /** Whether the AI mail workflows (auto drafts, summaries, labels) run for the holder's new mail. */
  aiWorkflows: z.boolean(),
  /** Mailboxes it may hold per provider; a provider left out may hold none. */
  mailboxes: z.partialRecord(z.enum(MAIL_PROVIDER_IDS), z.union([count, z.literal(UNLIMITED)])),
});

const mailboxLimitsSchema = z.object({
  daily: count,
  monthly: count,
  /** Emails a linked account may receive a month before it is disconnected: each one costs us. */
  received: count.optional(),
});

const catalogSchema = z
  .object({
    /** The plan every holder is on until a billing provider assigns one. */
    default: z.string(),
    /**
     * With no billing provider: `default` puts every holder on the default plan; `mailTypes` puts
     * a holder on the highest-ranked plan of the mail types (lib/mail-types) it holds mailboxes of.
     */
    withoutBilling: z.enum(['default', 'mailTypes']),
    /** What one mailbox of a provider may send, on any plan, within what its plan allows. */
    mailboxLimits: z.partialRecord(z.enum(MAIL_PROVIDER_IDS), mailboxLimitsSchema),
    /**
     * Marketing email from mailboxes people connected themselves, on any plan: what one business's
     * send together, apart from its other mail, and how many pace limits each may have.
     */
    connectedMarketing: z.object({ daily: count, monthly: count, paceLimits: count }),
    plans: z.record(z.string(), planSchema),
  })
  .transform(({ default: id, plans: config, ...rest }, ctx) => {
    const plans = Object.fromEntries(
      Object.entries(config).map(([id, plan]) => [id, { id, ...plan }]),
    );
    const defaultPlan = plans[id];
    if (!defaultPlan) ctx.addIssue({ code: 'custom', message: `default names no plan: ${id}` });
    const ranks = Object.values(plans).map((plan) => plan.rank);
    if (new Set(ranks).size !== ranks.length)
      ctx.addIssue({ code: 'custom', message: 'two plans share a rank' });
    return defaultPlan ? { plans, defaultPlan, ...rest } : z.NEVER;
  });

export type Plan = z.infer<typeof planSchema> & { id: string };
type MailboxLimits = z.infer<typeof mailboxLimitsSchema>;

export interface PlanCatalog {
  plans(): Record<string, Plan>;
  defaultPlan(): Plan;
  withoutBilling(): 'default' | 'mailTypes';
  mailboxLimits(provider: MailProviderId): MailboxLimits | undefined;
  connectedMarketing(): z.infer<typeof catalogSchema>['connectedMarketing'];
}

/** How many `provider` mailboxes `plan` allows. */
export const allowanceOf = (plan: Plan, provider: MailProviderId): Allowance =>
  plan.mailboxes[provider] ?? 0;

/** The same as a number, to compare plans by. */
export const accountPlaces = (plan: Plan, provider: MailProviderId) => {
  const allowed = allowanceOf(plan, provider);
  return allowed === UNLIMITED ? Infinity : allowed;
};

/** What a holder of all `held` gets: the highest-ranked plan, with the most mailboxes any allows. */
export const combinePlans = (held: Plan[]): Plan | undefined => {
  const [best] = held.toSorted((a, b) => b.rank - a.rank);
  if (!best) return;
  const mailboxes = Object.fromEntries(
    MAIL_PROVIDER_IDS.map((id) => [
      id,
      allowanceOf(
        held.reduce((a, b) => (accountPlaces(b, id) > accountPlaces(a, id) ? b : a), best),
        id,
      ),
    ]),
  );
  return { ...best, mailboxes };
};

// An invalid file fails the Worker's startup, so a bad catalog never deploys.
const { plans, defaultPlan, withoutBilling, mailboxLimits, connectedMarketing } =
  catalogSchema.parse(sendPlans);

export const planCatalog: PlanCatalog = {
  plans: () => plans,
  defaultPlan: () => defaultPlan,
  withoutBilling: () => withoutBilling,
  mailboxLimits: (provider) => mailboxLimits[provider],
  connectedMarketing: () => connectedMarketing,
};

/** The limit that `recipients` more sends would pass, if any. */
export const overLimit = (usage: SendUsage, recipients: number) =>
  usage.sentToday + recipients > usage.dailyLimit
    ? 'dayLimit'
    : usage.sentThisMonth + recipients > usage.monthlyLimit
      ? 'monthLimit'
      : null;
