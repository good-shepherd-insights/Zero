import { organization, outreachOptOut } from '../../db/schema';
import { mailProviders } from '../mail-providers';
import type { OptOut } from '../driver/types';
import { eq, inArray } from 'drizzle-orm';
import { logError } from '../log-error';
import { addOptOuts } from './opt-outs';
import type { DB } from '../../db';

const countReasons = (entries: Pick<OptOut, 'reason'>[]) => {
  const counts: Partial<Record<OptOut['reason'], number>> = {};
  for (const { reason } of entries) counts[reason] = (counts[reason] ?? 0) + 1;
  return counts;
};

/**
 * Adds the opt-outs that mail providers keep themselves to the businesses' own lists: all of them,
 * or `organizationId`'s. Again adds only what is new. Throws when a provider's list can't be read.
 */
export const copyOptOuts = async (db: DB, organizationId?: string) => {
  const kept = (
    await Promise.all(mailProviders.map((provider) => provider.optOuts?.(organizationId) ?? []))
  ).flat();
  const ids = new Set(kept.flatMap((entry) => entry.organizationId ?? []));
  // A provider's account may also serve businesses this database doesn't have.
  const here = new Set(
    ids.size
      ? (
          await db
            .select({ id: organization.id })
            .from(organization)
            .where(inArray(organization.id, [...ids]))
        ).map(({ id }) => id)
      : [],
  );
  const ours = kept.flatMap(({ organizationId: id, ...entry }) =>
    id && here.has(id) ? [{ ...entry, organizationId: id }] : [],
  );
  return {
    found: countReasons(ours),
    added: countReasons(await addOptOuts(db, ours)),
    /** Of no business: should be none, as nobody's list has them. */
    unowned: kept.filter((entry) => !entry.organizationId && entry.reason === 'unsubscribe').length,
  };
};

/**
 * Tells mail providers who opted out of a business's marketing email, so what they already hold for
 * them doesn't go. Never throws: `shareAllOptOuts` says it again every day.
 */
export const shareOptOuts = async (organizationId: string, addresses: string[]) => {
  await Promise.all(
    mailProviders.map((provider) =>
      provider
        .addOptOuts?.(organizationId, addresses)
        .catch((error: unknown) =>
          logError('opt-out share', error, undefined, { org: organizationId }),
        ),
    ),
  );
};

/** `shareOptOuts` for every business: all of its list, as a provider may have missed any of it. */
export const shareAllOptOuts = async (db: DB) => {
  const businesses = await db
    .selectDistinct({ id: outreachOptOut.organizationId })
    .from(outreachOptOut);
  for (const { id } of businesses) {
    const entries = await db
      .select({ address: outreachOptOut.address })
      .from(outreachOptOut)
      .where(eq(outreachOptOut.organizationId, id));
    await shareOptOuts(
      id,
      entries.map(({ address }) => address),
    );
  }
};
