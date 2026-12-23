import { escapeXml } from '../../thread-workflow-utils/workflow-utils';
import { unsubscribe } from '../../../../mail/messages/en.json';
import { connection, outreachOptOut } from '../../db/schema';
import { notStarted } from '../driver/send-fate';
import { MailSendError } from '../driver/types';
import { and, eq, inArray } from 'drizzle-orm';
import { copyOptOuts } from './copy-opt-outs';
import { withFreshDb } from '../server-utils';
import { sendingBusiness } from './business';
import { unsubscribeLinks } from './link';

/** What one person's copy of a marketing email adds to it. */
export interface CopyTerms {
  footer: string;
  headers: Record<string, string>;
}

/**
 * What a marketing email from `connectionId` must carry, by recipient; one who opted out is not in
 * it. Throws before anything went when the business gave no postal address, or when who opted out
 * can't be read.
 */
export const marketingTerms = async (connectionId: string, people: string[]) => {
  const terms = await withFreshDb(async (db) => {
    const mailbox = await db.query.connection.findFirst({
      columns: { id: true, userId: true, email: true },
      where: eq(connection.id, connectionId),
    });
    const business = mailbox && (await sendingBusiness(db, mailbox));
    if (!business?.postalAddress) return null;
    // shortcut: reads a provider's whole list for every email, remember the last copy once a list
    // reaches some thousands.
    await copyOptOuts(db, business.id);
    const optedOut = await db
      .select({ address: outreachOptOut.address })
      .from(outreachOptOut)
      .where(
        and(
          eq(outreachOptOut.organizationId, business.id),
          inArray(outreachOptOut.address, people),
        ),
      );
    const stopped = new Set(optedOut.map(({ address }) => address));
    const sender = escapeXml(`${business.name}, ${business.postalAddress}`);
    return new Map(
      await Promise.all(
        people
          .filter((address) => !stopped.has(address))
          .map(async (address): Promise<[string, CopyTerms]> => {
            const { page, oneClick } = await unsubscribeLinks({
              organizationId: business.id,
              address,
            });
            return [
              address,
              {
                footer: `<div style="${FOOTER}">${sender}<br><a href="${page}">${unsubscribe.submit}</a></div>`,
                headers: {
                  'List-Unsubscribe': `<${oneClick}>`,
                  'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
                },
              },
            ];
          }),
      ),
    );
  }).catch(notStarted('Could not read who opted out'));
  if (!terms)
    throw new MailSendError('The business has no postal address', 'E_NO_POSTAL_ADDRESS', {
      is: 'notSent',
      reason: 'noPostalAddress',
    });
  return terms;
};

/** Kept by `cleanMailHtml`. */
const FOOTER =
  'margin-top:32px;border-top:1px solid #dcdcdc;padding-top:16px;font-size:13px;color:#5d5d5d';
