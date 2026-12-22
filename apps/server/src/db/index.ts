import { drizzle } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';
import * as schema from './schema';
import { sql } from 'drizzle-orm';

const createDrizzle = (conn: Sql) => drizzle(conn, { schema });

export const createDb = (url: string) => {
  const conn = postgres(url);
  const db = createDrizzle(conn);
  return { db, conn };
};

export type DB = ReturnType<typeof createDrizzle>;

/**
 * For a read that decides who may do what: goes in its WHERE, and is always true. Hyperdrive answers
 * a plain read from its cache for up to 75 seconds, but caches no query that uses now(), and this
 * costs one round trip where a transaction (withFreshDb) takes three:
 * developers.cloudflare.com/hyperdrive/concepts/query-caching
 */
export const uncached = sql`now() is not null`;
