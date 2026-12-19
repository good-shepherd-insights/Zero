// Real Postgres, separate connections. Runs only with PG_URL set (throwaway local server).
import { describe, expect, it, vi } from 'vitest';
import { createDb } from '../../../db';

vi.mock('../../memory/recall', () => ({}));
vi.mock('../../mail-providers', () => ({
  mailProviders: [
    { id: 'cloudflare', capabilities: { recall: true } },
    { id: 'imap', capabilities: { recall: false } },
  ],
}));
const { contextConfig, mailboxMemoryStore } = await import('.');

describe.skipIf(!process.env.PG_URL)('memory cap on real Postgres', () => {
  it('holds under 10 concurrent writers, 20 rounds', async () => {
    const { db, conn } = createDb(process.env.PG_URL!);
    const max = contextConfig.memory.maxFacts;
    await conn.unsafe(`DROP TABLE IF EXISTS mail0_mailbox_memory;
      CREATE TABLE mail0_mailbox_memory (connection_id text NOT NULL, key text NOT NULL, fact text NOT NULL, source text NOT NULL, updated_at timestamp NOT NULL DEFAULT now(), PRIMARY KEY (connection_id, key));`);
    const counts: number[] = [];
    const backends = new Set<number>();
    for (let round = 0; round < 20; round++) {
      await conn.unsafe(`DELETE FROM mail0_mailbox_memory;
        INSERT INTO mail0_mailbox_memory (connection_id, key, fact, source)
        SELECT 'box', 'k' || i, 'f', 'user' FROM generate_series(1, ${max - 3}) i`);
      const store = mailboxMemoryStore(db, { orgId: 'o', connectionId: 'box', userId: 'u' });
      await Promise.allSettled(
        Array.from({ length: 10 }, async (_, i) => {
          await conn.begin(async (tx) =>
            backends.add((await tx`SELECT pg_backend_pid() AS p`)[0]!.p),
          );
          return store.remember({ key: `r${round}-${i}`, fact: 'f', source: 'user' });
        }),
      );
      const [row] =
        await conn`SELECT count(*)::int AS n FROM mail0_mailbox_memory WHERE connection_id = 'box'`;
      counts.push(row!.n);
    }
    console.log(
      JSON.stringify({
        cap: max,
        connections: backends.size,
        overCap: counts.filter((n) => n > max).length,
        max: Math.max(...counts),
      }),
    );
    await conn.end();
    expect(counts.every((n) => n === max)).toBe(true);
  }, 60_000);
});
