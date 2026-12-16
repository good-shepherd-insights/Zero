/**
 * Sending plans: name, monthly price, limits and mailbox allowances, by plan id. They come from a
 * `PlanCatalog`; the one in use is send-plans.json, checked at startup. A catalog kept elsewhere
 * (KV, a database, a billing service) implements the same interface.
 * shortcut: the outreach plan's `monthly` should count mail received too; only sends count so far.
 */
import type { MailProviderId } from '../mail-providers/ids';
import sendPlans from './send-plans.json';
import { z } from 'zod';

/** A plan's mailbox allowance for one provider: a count, or no limit. */
export const UNLIMITED = 'unlimited' as const;
type Allowance = number | typeof UNLIMITED;

const count = z.number().int().min(0);

const planSchema = z.object({
  name: z.string().min(1),
  price: z.object({ amount: z.number().min(0), currency: z.string().length(3) }),
  /** Recipients per UTC day and per calendar month. */
  daily: count,
  monthly: count,
  /** Attachment pages each mailbox may turn into text a month. */
  attachmentPages: count,
  /** Mailboxes it may hold per provider; a provider left out may hold none. */
  mailboxes: z.record(z.string(), z.union([count, z.literal(UNLIMITED)])),
});

const catalogSchema = z
  .object({
    /** The plan every holder is on until a billing provider assigns one. */
    default: z.string(),
    plans: z.record(z.string(), planSchema),
  })
  .transform(({ default: id, plans }, ctx) => {
    const defaultPlan = plans[id];
    if (defaultPlan) return { plans, defaultPlan };
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `default names no plan: ${id}` });
    return z.NEVER;
  });

export type Plan = z.infer<typeof planSchema>;

export interface PlanCatalog {
  plans(): Record<string, Plan>;
  defaultPlan(): Plan;
}

/** How many `provider` mailboxes `plan` allows. */
export const allowanceOf = (plan: Plan, provider: MailProviderId): Allowance =>
  plan.mailboxes[provider] ?? 0;

// An invalid file fails the Worker's startup, so a bad catalog never deploys.
const { plans, defaultPlan } = catalogSchema.parse(sendPlans);

export const planCatalog: PlanCatalog = { plans: () => plans, defaultPlan: () => defaultPlan };
