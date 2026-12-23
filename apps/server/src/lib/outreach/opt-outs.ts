import { addressOf } from '../driver/outgoing-mime';
import { outreachOptOut } from '../../db/schema';
import type { OptOut } from '../driver/types';
import type { Unsubscriber } from './link';
import { desc, eq } from 'drizzle-orm';
import type { DB } from '../../db';

type Entry = Unsubscriber & Pick<OptOut, 'reason'> & { createdAt?: string };

/** Rows per statement: Postgres takes at most 65,535 values in one. */
const BATCH = 1000;
/** shortcut: Settings shows the newest 1000, page through them when a business has more. */
const SHOWN = 1000;

/** An address as the opt-out list keeps it: bare, in lower case. For writing and for looking up. */
export const optOutAddress = (address: string) => addressOf(address).toLowerCase();

/**
 * Stops the businesses' marketing email to these addresses; returns the ones that are new. Again
 * changes nothing: the first reason stays.
 */
export const addOptOuts = async (db: DB, entries: Entry[]) => {
  const added: Pick<OptOut, 'reason'>[] = [];
  for (let i = 0; i < entries.length; i += BATCH)
    added.push(
      ...(await db
        .insert(outreachOptOut)
        .values(
          entries.slice(i, i + BATCH).map(({ organizationId, address, reason, createdAt }) => ({
            organizationId,
            address: optOutAddress(address),
            reason,
            createdAt: createdAt ? new Date(createdAt) : new Date(),
          })),
        )
        .onConflictDoNothing()
        .returning({ reason: outreachOptOut.reason })),
    );
  return added;
};

/** Who a business may not send marketing email to, newest first. */
export const optOutsOf = async (db: DB, organizationId: string): Promise<OptOut[]> =>
  (
    await db
      .select()
      .from(outreachOptOut)
      .where(eq(outreachOptOut.organizationId, organizationId))
      .orderBy(desc(outreachOptOut.createdAt))
      .limit(SHOWN)
  ).map(({ address, reason, createdAt }) => ({
    address,
    reason,
    createdAt: createdAt.toISOString(),
  }));
