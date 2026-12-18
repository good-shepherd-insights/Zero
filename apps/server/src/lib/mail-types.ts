/**
 * The kinds of mail a business can send, offered at signup. Each names its plan (an id in the plan
 * catalog, lib/usage/plans) and its sending provider; the client gets everything but the provider,
 * so the UI never names one. The list is mail-types.json, checked at startup: a new kind is one
 * entry there.
 */
import { MAIL_PROVIDER_IDS } from './mail-providers/ids';
import { planCatalog } from './usage/plans';
import entries from './mail-types.json';
import { z } from 'zod';

const mailTypeSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  blurb: z.string(),
  /** Inbox delivery, 1 to 5, and its word. Our labels, not measured placement. */
  delivery: z.object({ tier: z.number().int().min(1).max(5), label: z.string() }),
  /** Its plan's id in the plan catalog. */
  plan: z.string(),
  provider: z.enum(MAIL_PROVIDER_IDS),
  /** Where its mail is sent from, as the signup card says it. */
  sendsFrom: z.string(),
  /** The card's icon, by name. */
  icon: z.enum(['mail', 'megaphone']),
  /** An unsubscribe link is added to every send. */
  unsubscribeLink: z.boolean(),
  notFor: z.string().optional(),
});

/** The mail types with their catalog plans; a bad entry or unknown plan fails the Worker's startup. */
export const MAIL_TYPES = z
  .array(mailTypeSchema)
  .parse(entries)
  .map((type) => {
    const plan = planCatalog.plans()[type.plan];
    if (!plan)
      throw new Error(`Mail type ${type.id} names a plan not in the catalog: ${type.plan}`);
    return { ...type, plan };
  });
