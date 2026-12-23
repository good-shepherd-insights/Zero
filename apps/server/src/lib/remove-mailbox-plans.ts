import { basePlansToEnd, endBasePlans } from './usage/add-ons';
import { removeMailboxes } from './remove-mailbox';
import { mailProviders } from './mail-providers';
import { withDb } from './server-utils';
import { logError } from './log-error';

/**
 * removeMailboxes, and cancels the plans bought only for these mailboxes once their rows are gone;
 * nothing if `deleteRows` answers false, for having deleted nothing. `leaving` is whose account goes
 * with them, and with it the base plans of businesses nobody else is in. `renews` tells that such a
 * plan still renews.
 */
export const removeMailboxesAndPlans = async (
  connectionIds: string[],
  deleteRows: () => Promise<unknown>,
  leaving?: string,
) => {
  // First: reads what goes with the rows, and may refuse an account whose plan nobody could cancel.
  const stops: (() => Promise<boolean>)[] = [];
  for (const provider of mailProviders)
    if (provider.stopRenewal) stops.push(await provider.stopRenewal(connectionIds, leaving));
  if (leaving) {
    const ends = await withDb((db) => basePlansToEnd(db, leaving));
    stops.push(() => withDb((db) => endBasePlans(db, ends)));
  }
  if ((await removeMailboxes(connectionIds, deleteRows)) === false) return { renews: false };
  let renews = false;
  for (const stop of stops)
    renews =
      !(await stop().catch((error) => {
        logError('plan renewal stop', error);
        return false;
      })) || renews;
  return { renews };
};
