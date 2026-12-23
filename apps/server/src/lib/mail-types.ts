/**
 * The kinds of mail a business can send, offered at signup. Each names its plan (an id in the plan
 * catalog, lib/usage/plans) and its sending provider; the client gets everything but the provider,
 * so the UI never names one. Each type's words are the client's
 * pages.settings.connections.mailType.types.<id> messages. The list is mail-types.json, checked at
 * startup: a new kind is one entry there.
 */
import { MAIL_PROVIDER_IDS } from './mail-providers/ids';
import { planCatalog } from './usage/plans';
import entries from './mail-types.json';
import { z } from 'zod';

const mailTypeSchema = z.object({
  id: z.string().min(1),
  /** Inbox delivery, 1 to 5. Our rating, not measured placement. */
  delivery: z.number().int().min(1).max(5),
  /** Its plan's id in the plan catalog. */
  plan: z.string(),
  provider: z.enum(MAIL_PROVIDER_IDS),
  /** Other providers whose mailboxes send this kind unless told otherwise. */
  alsoUsualFor: z.array(z.enum(MAIL_PROVIDER_IDS)).default([]),
  /** The card's icon, by name. */
  icon: z.enum(['mail', 'megaphone']),
  /** An unsubscribe link is added to every send. */
  unsubscribeLink: z.boolean(),
});

/** The mail types with their catalog plans; a bad entry or unknown plan fails the Worker's startup. */
export const MAIL_TYPES = z
  .array(mailTypeSchema)
  .min(1)
  .parse(entries)
  .map((type) => {
    const plan = planCatalog.plans()[type.plan];
    if (!plan)
      throw new Error(`Mail type ${type.id} names a plan not in the catalog: ${type.plan}`);
    return { ...type, plan };
  });

/**
 * The first entry: the type when none is named, such as a domain set up before sessions saved
 * their type. Reordering mail-types.json changes it.
 */
export const DEFAULT_MAIL_TYPE = MAIL_TYPES[0]!;

/**
 * The kind of mail a mailbox sends: the one chosen for it, else its provider's usual one. Throws on
 * a chosen type the list no longer has, so marketing mail never goes out as business mail.
 */
export const mailTypeOf = (mailbox: { providerId: string; mailType: string | null }) => {
  if (mailbox.mailType === null)
    return (
      MAIL_TYPES.find(({ provider, alsoUsualFor }) =>
        [provider, ...alsoUsualFor].some((id) => id === mailbox.providerId),
      ) ?? DEFAULT_MAIL_TYPE
    );
  const chosen = MAIL_TYPES.find(({ id }) => id === mailbox.mailType);
  if (!chosen) throw new Error(`Mail type not in the list: ${mailbox.mailType}`);
  return chosen;
};
