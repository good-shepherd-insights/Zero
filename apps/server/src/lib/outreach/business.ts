import { hostedMailbox, organization } from '../../db/schema';
import { and, eq, isNotNull } from 'drizzle-orm';
import { memberBusiness } from '../teams';
import { companyOf } from '../zitadel';
import type { DB } from '../../db';

/**
 * The business a mailbox sends outreach for: the one that pays for it as a linked account, else
 * the one that owns its domain, else its holder's company, as for a gmail.com address.
 */
export const sendingBusiness = async (
  db: DB,
  mailbox: { id: string; userId: string; email: string },
) => {
  const [paying] = await db
    .select({ id: hostedMailbox.payerId })
    .from(hostedMailbox)
    .where(and(eq(hostedMailbox.connectionId, mailbox.id), isNotNull(hostedMailbox.payerId)));
  const [owning] = paying ? [] : await memberBusiness(db, mailbox);
  const id = (paying ?? owning)?.id ?? (await companyOf(db, mailbox.userId))?.organizationId;
  return id
    ? db.query.organization.findFirst({
        columns: { id: true, name: true, postalAddress: true },
        where: eq(organization.id, id),
      })
    : undefined;
};
