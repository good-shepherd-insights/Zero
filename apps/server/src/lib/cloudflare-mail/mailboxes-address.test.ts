import { findMailboxesByAddress, pendingOn } from './mailboxes';
import { describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

vi.mock('../../env', () => ({ env: {} }));

describe('findMailboxesByAddress', () => {
  it("finds every hosted mailbox but pending ones, or only one provider's", async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_connection (id text PRIMARY KEY, provider_id text NOT NULL);
      CREATE TABLE mail0_hosted_mailbox (address text PRIMARY KEY, connection_id text NOT NULL REFERENCES mail0_connection(id), status text NOT NULL, payer_id text, linked_id text, linked_account text);
      CREATE TABLE mail0_hosted_address (address text PRIMARY KEY, connection_id text, deleted_at timestamp);
      INSERT INTO mail0_connection VALUES ('cf', 'cloudflare'), ('ai', 'aiinbx'), ('p', 'cloudflare');
      INSERT INTO mail0_hosted_mailbox VALUES ('me@hosted.test', 'cf', 'active'), ('me@cold.test', 'ai', 'suspended'), ('me@pending.test', 'p', 'pending');`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    // A pending mailbox's domain is unproven: it never receives.
    const both = ['me@hosted.test', 'me@cold.test', 'me@pending.test'];

    expect((await findMailboxesByAddress(db, both)).map((m) => m.connectionId).sort()).toEqual([
      'ai',
      'cf',
    ]);
    expect(await findMailboxesByAddress(db, both, 'aiinbx')).toEqual([
      { address: 'me@cold.test', connectionId: 'ai' },
    ]);
    await pg.close();
  });

  it("lists a domain's pending mailboxes: the user's own, or everyone else's", async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL);
      CREATE TABLE mail0_hosted_mailbox (address text PRIMARY KEY, connection_id text NOT NULL, domain text NOT NULL, status text NOT NULL);
      INSERT INTO mail0_connection VALUES ('mine', 'owner'), ('theirs', 'other'), ('active', 'other'), ('elsewhere', 'other');
      INSERT INTO mail0_hosted_mailbox VALUES ('a@acme.test', 'mine', 'acme.test', 'pending'),
        ('b@acme.test', 'theirs', 'acme.test', 'pending'), ('c@acme.test', 'active', 'acme.test', 'active'),
        ('d@other.test', 'elsewhere', 'other.test', 'pending');`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    expect(await pendingOn(db, 'acme.test', 'owner', true)).toEqual([{ id: 'mine' }]);
    expect(await pendingOn(db, 'acme.test', 'owner', false)).toEqual([{ id: 'theirs' }]);
    await pg.close();
  });
});
