import { and, asc, gt, inArray, isNotNull } from 'drizzle-orm';
import { connection } from '../db/schema';
import type { DB } from '../db';

/**
 * The signed-in connections of `providerIds`, `size` at a time in id order (keyset paging on the
 * primary key), so a sweep never loads every mailbox at once. No ids, no query.
 */
export async function* connectionPages(db: DB, providerIds: string[], size = 500) {
  for (let after = ''; providerIds.length; ) {
    const page = await db
      .select({ id: connection.id, providerId: connection.providerId })
      .from(connection)
      .where(
        and(
          inArray(connection.providerId, providerIds),
          isNotNull(connection.accessToken),
          isNotNull(connection.refreshToken),
          gt(connection.id, after),
        ),
      )
      .orderBy(asc(connection.id))
      .limit(size);
    if (page.length) yield page;
    if (page.length < size) return;
    after = page.at(-1)!.id;
  }
}
