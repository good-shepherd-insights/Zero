import { and, desc, eq, inArray } from 'drizzle-orm';
import { addressOf } from '../driver/outgoing-mime';
import { outreachOptOut } from '../../db/schema';
import type { OptOut } from '../driver/types';
import type { Unsubscriber } from './link';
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

/** Which of these addresses, as `optOutAddress` gives them, a business may not send it to. */
export const optedOutOf = async (db: DB, organizationId: string, addresses: string[]) =>
  new Set(
    (
      await db
        .select({ address: outreachOptOut.address })
        .from(outreachOptOut)
        .where(
          and(
            eq(outreachOptOut.organizationId, organizationId),
            inArray(outreachOptOut.address, addresses),
          ),
        )
    ).map(({ address }) => address),
  );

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
