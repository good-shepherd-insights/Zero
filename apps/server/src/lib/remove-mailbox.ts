import { getZeroAgent } from './server-utils';
import { logError } from './log-error';

/**
 * Deletes mailboxes with all they hold, the way every mailbox removal goes. `deleteRows` removes
 * the connection rows, and the database drops their AI facts and shares with them; it answers false
 * when it deleted nothing. Each mailbox wipes the rest itself a few minutes later (wipeRemoved),
 * retried until it works. That is queued before the rows go, so a failure between the two can't
 * leave anything behind; a mailbox whose row is still there then keeps everything.
 *
 * `leaving` is whose account goes with them. `renews` tells that a plan bought only for these
 * mailboxes still renews; it is canceled only once the rows are gone.
 */
export const removeMailboxes = async (
  connectionIds: string[],
  deleteRows: () => Promise<unknown>,
  leaving?: string,
) => {
  // Loaded here: providers import this module, and some read each other as they load.
  const { mailProviders } = await import('./mail-providers');
  // First: reads what goes with the rows, and may refuse an account whose plan nobody could cancel.
  const stops: (() => Promise<boolean>)[] = [];
  for (const provider of mailProviders)
    if (provider.stopRenewal) stops.push(await provider.stopRenewal(connectionIds, leaving));
  await Promise.all(
    connectionIds.map(async (id) =>
      // Without its login: a mailbox that needs reconnecting can still be removed.
      (await getZeroAgent(id, { initializeAuth: false })).scheduleWipe(),
    ),
  );
  if ((await deleteRows()) === false) return { renews: false };
  let renews = false;
  for (const stop of stops)
    renews =
      !(await stop().catch((error) => {
        logError('plan renewal stop', error);
        return false;
      })) || renews;
  return { renews };
};
