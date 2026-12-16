import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { describe, expect, it, vi } from 'vitest';
import * as schema from '../../db/schema';
import type { DB } from '../../db';
import { findMailboxesByAddress } from './mailboxes';

vi.mock('../../env', () => ({ env: {} }));

describe('findMailboxesByAddress', () => {
  it("finds every hosted mailbox, or only one provider's", async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_connection (id text PRIMARY KEY, provider_id text NOT NULL);
      CREATE TABLE mail0_cloudflare_mailbox (address text PRIMARY KEY, connection_id text NOT NULL REFERENCES mail0_connection(id));
      INSERT INTO mail0_connection VALUES ('cf', 'cloudflare'), ('ai', 'aiinbx');
      INSERT INTO mail0_cloudflare_mailbox VALUES ('me@hosted.test', 'cf'), ('me@cold.test', 'ai');`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    const both = ['me@hosted.test', 'me@cold.test'];

    expect((await findMailboxesByAddress(db, both)).map((m) => m.connectionId).sort()).toEqual(['ai', 'cf']);
    expect(await findMailboxesByAddress(db, both, 'aiinbx')).toEqual([
      { address: 'me@cold.test', connectionId: 'ai' },
    ]);
    await pg.close();
  });
});
