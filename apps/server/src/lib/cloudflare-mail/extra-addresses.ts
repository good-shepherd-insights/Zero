/**
 * The rows of hosted mailboxes' extra addresses (`hosted_address`); a mailbox's main address is
 * `hosted_mailbox.address`. Who may change them, and to what: lib/mailbox-addresses.ts.
 */
import { and, eq, gt, isNull, lt, or, sql } from 'drizzle-orm';
import { hostedAddress } from '../../db/schema';
import config from '../mailbox-addresses.json';
import type { DB } from '../../db';

const heldSince = () => new Date(Date.now() - config.heldDays * 86_400_000);

/** Until the transaction ends, nobody else opens a mailbox on `address` or adds it to one. */
export const lockAddress = (tx: Pick<DB, 'execute'>, address: string) =>
  tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`address:${address}`}))`);

/**
 * Whether `address` (lowercase) is a mailbox's extra one, or was until lately: a deleted one is
 * held, so its mail doesn't reach a stranger. The mailbox it was deleted from (`takenBackBy`) can
 * take it back.
 */
export const isExtraAddress = async (
  db: Pick<DB, 'select'>,
  address: string,
  takenBackBy?: string,
) => {
  const [row] = await db
    .select({ connectionId: hostedAddress.connectionId, deletedAt: hostedAddress.deletedAt })
    .from(hostedAddress)
    .where(
      and(
        eq(hostedAddress.address, address),
        or(isNull(hostedAddress.deletedAt), gt(hostedAddress.deletedAt, heldSince())),
      ),
    );
  return !!row && !(row.deletedAt && takenBackBy && row.connectionId === takenBackBy);
};

/** A mailbox's extra addresses in use. */
export const inUse = (connectionId: string) =>
  and(eq(hostedAddress.connectionId, connectionId), isNull(hostedAddress.deletedAt));

/** They, oldest first; without a name they send under the mailbox's. */
export const extraAddresses = (db: Pick<DB, 'select'>, connectionId: string) =>
  db
    .select({
      email: hostedAddress.address,
      name: hostedAddress.name,
      isDefault: hostedAddress.isDefault,
    })
    .from(hostedAddress)
    .where(inUse(connectionId))
    .orderBy(hostedAddress.createdAt, hostedAddress.address);
export type ExtraAddress = Awaited<ReturnType<typeof extraAddresses>>[number];

/** What a row becomes when its address is deleted: held, and nobody's name on it. */
export const deletedNow = () => ({ deletedAt: new Date(), name: null, isDefault: false });

/** The daily sweep: starts the hold of addresses whose mailbox is gone, and ends the old ones. */
export const sweepExtraAddresses = async (db: Pick<DB, 'update' | 'delete'>) => {
  await db
    .update(hostedAddress)
    .set(deletedNow())
    .where(and(isNull(hostedAddress.connectionId), isNull(hostedAddress.deletedAt)));
  await db.delete(hostedAddress).where(lt(hostedAddress.deletedAt, heldSince()));
};
