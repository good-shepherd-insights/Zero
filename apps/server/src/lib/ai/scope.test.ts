import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

vi.mock('../../env', () => ({ env: {} }));

const pg = new PGlite();
const queries: string[] = [];
const logger = { logQuery: (query: string) => void queries.push(query) };
const db = drizzle(pg, { schema, logger }) as unknown as DB;
const { AiScopeError, ownerAiScope, resolveAiScope } = await import('./scope');

beforeAll(async () => {
  await pg.exec(`CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text, access_token text, refresh_token text, scope text NOT NULL DEFAULT '', provider_id text NOT NULL, expires_at timestamp NOT NULL DEFAULT now(), created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());
    INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('acme.test', 'biz', 'cloudflare'), ('else.test', 'other', 'cloudflare');
    INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'admin'), ('2', 'biz', 'bo', 'member'), ('3', 'other', 'dee', 'owner');
    INSERT INTO mail0_connection (id, user_id, email, provider_id) VALUES
      ('bo-box', 'bo', 'bo@acme.test', 'cloudflare'),
      ('ann-box', 'ann', 'ann@acme.test', 'cloudflare'),
      ('dee-box', 'dee', 'dee@else.test', 'cloudflare'),
      ('solo-box', 'sol', 'sol@gmail.test', 'google');`);
});

afterAll(() => pg.close());

describe('resolveAiScope', () => {
  it("gives the holder their mailbox with their business's org", async () => {
    expect(await resolveAiScope(db, 'bo', 'bo-box')).toEqual({
      orgId: 'biz',
      connectionId: 'bo-box',
      userId: 'bo',
    });
  });

  it('reads who holds the mailbox past the database cache', async () => {
    queries.length = 0;
    await resolveAiScope(db, 'bo', 'bo-box');
    expect(queries.find((q) => q.includes('from "mail0_connection"'))).toContain('now()');
  });

  it('gives no org for a mailbox off any business domain', async () => {
    expect((await resolveAiScope(db, 'sol', 'solo-box')).orgId).toBeNull();
  });

  it("refuses a colleague's mailbox, even an admin's, and another business's", async () => {
    await expect(resolveAiScope(db, 'ann', 'bo-box')).rejects.toBeInstanceOf(AiScopeError);
    await expect(resolveAiScope(db, 'bo', 'ann-box')).rejects.toBeInstanceOf(AiScopeError);
    await expect(resolveAiScope(db, 'dee', 'bo-box')).rejects.toBeInstanceOf(AiScopeError);
    await expect(resolveAiScope(db, 'bo', 'dee-box')).rejects.toBeInstanceOf(AiScopeError);
  });
});

describe('ownerAiScope', () => {
  it("gives a mailbox's background work its holder and their org, and refuses a gone mailbox", async () => {
    expect(await ownerAiScope(db, 'dee-box')).toEqual({
      orgId: 'other',
      connectionId: 'dee-box',
      userId: 'dee',
    });
    await expect(ownerAiScope(db, 'gone-box')).rejects.toBeInstanceOf(AiScopeError);
  });
});
