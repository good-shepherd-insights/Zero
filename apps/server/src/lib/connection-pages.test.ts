import { connectionPages } from './connection-pages';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../db/schema';
import { expect, it } from 'vitest';
import type { DB } from '../db';

it('pages only the named providers with tokens, in id order, never past the size', async () => {
  const pg = new PGlite();
  await pg.exec(`CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL,
    name text, picture text, access_token text, refresh_token text, scope text NOT NULL DEFAULT '',
    provider_id text NOT NULL, expires_at timestamp NOT NULL DEFAULT now(), created_at timestamp NOT NULL DEFAULT now(),
    updated_at timestamp NOT NULL DEFAULT now());
    INSERT INTO mail0_connection (id, user_id, email, access_token, refresh_token, provider_id) VALUES
      ('a', 'u', 'a@x', 't', 'r', 'google'), ('b', 'u', 'b@x', 't', 'r', 'cloudflare'),
      ('c', 'u', 'c@x', 't', 'r', 'imap'), ('d', 'u', 'd@x', NULL, 'r', 'google'),
      ('e', 'u', 'e@x', 't', 'r', 'google'), ('f', 'u', 'f@x', 't', 'r', 'imap');`);
  const db = drizzle(pg, { schema }) as unknown as DB;
  const ids = async (providers: string[]) => {
    const pages: string[][] = [];
    for await (const page of connectionPages(db, providers, 2)) pages.push(page.map((c) => c.id));
    return pages;
  };
  expect(await ids(['google', 'imap'])).toEqual([
    ['a', 'c'],
    ['e', 'f'],
  ]);
  expect(await ids(['google'])).toEqual([['a', 'e']]);
  expect(await ids([])).toEqual([]);
});
