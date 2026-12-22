import { getZeroAgent } from './server-utils';

/**
 * Deletes mailboxes with all they hold, the way every mailbox removal goes. `deleteRows` removes
 * the connection rows, and the database drops their AI facts and shares with them. Each mailbox
 * wipes the rest itself a few minutes later (wipeRemoved), retried until it works. That is queued
 * before the rows go, so a failure between the two can't leave anything behind; a mailbox whose
 * row is still there then keeps everything. Answers what `deleteRows` does.
 *
 * One that a paid plan may cover goes through removeMailboxesAndPlans. This knows no provider: they
 * open mailboxes, which imports this.
 */
export const removeMailboxes = async <T>(connectionIds: string[], deleteRows: () => Promise<T>) => {
  await Promise.all(
    connectionIds.map(async (id) =>
      // Without its login: a mailbox that needs reconnecting can still be removed.
      (await getZeroAgent(id, { initializeAuth: false })).scheduleWipe(),
    ),
  );
  return deleteRows();
};
