import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { claimPending } from '../../lib/cloudflare-mail/domains';
import { readdirSync, readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';
import { join } from 'node:path';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
const openMailbox = vi.fn(async () => ({ id: 'new' }));
vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/cloudflare-mail/open-mailbox', () => ({ openMailbox }));
vi.mock('../../lib/server-utils', () => ({
  withDb: (run: (db: DB) => unknown) => run(db),
  withFreshDb: (run: (db: DB) => unknown) => run(db),
}));
const { cloudflareMailRouter } = await import('./cloudflare-mail');
const open = (id: string, domain: string) =>
  cloudflareMailRouter
    .createCaller({ sessionUser: { id } } as never)
    .createMailbox({ localPart: 'new', domain });

const migrations = join(__dirname, '../../db/migrations');
beforeAll(async () => {
  for (const file of readdirSync(migrations)
    .filter((f) => f.endsWith('.sql'))
    .sort())
    await pg.exec(readFileSync(join(migrations, file), 'utf8'));
  await pg.exec(`INSERT INTO mail0_user (id, name, email, email_verified, created_at, updated_at)
      SELECT id, id, id || '@home.test', true, now(), now() FROM unnest(ARRAY['ann', 'bo', 'cy', 'gone']) id;
    INSERT INTO mail0_organization (id, name, slug, created_at) VALUES ('biz', 'Biz', 'biz', now());
    INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('acme.test', 'biz', 'cloudflare');
    INSERT INTO mail0_member (id, organization_id, user_id, role, created_at)
      VALUES ('m-ann', 'biz', 'ann', 'admin', now()), ('m-bo', 'biz', 'bo', 'member', now());
    INSERT INTO mail0_cloudflare_mail_domain (domain, user_id, state, created_at, updated_at)
      VALUES ('acme.test', 'gone', 'live', now(), now()), ('own.test', 'cy', 'live', now(), now());`);
});
afterAll(() => pg.close());

describe('opening an address on a connected domain', () => {
  it("takes the business's owner or an admin, not whoever connected it before leaving", async () => {
    for (const id of ['gone', 'bo', 'cy'])
      await expect(open(id, 'acme.test')).rejects.toMatchObject({ reason: 'domainOwnedElsewhere' });
    expect(openMailbox).not.toHaveBeenCalled();
    expect(await open('ann', 'acme.test')).toEqual({ id: 'new' });
  });

  it('takes who connected it while no business has it', async () => {
    expect(await open('cy', 'own.test')).toEqual({ id: 'new' });
    await expect(open('ann', 'own.test')).rejects.toMatchObject({ reason: 'domainOwnedElsewhere' });
  });
});

describe('a live domain whose connector is gone', () => {
  const owner = async (domain: string) =>
    (
      await pg.query<{ user_id: string | null }>(
        'SELECT user_id FROM mail0_cloudflare_mail_domain WHERE domain = $1',
        [domain],
      )
    ).rows[0]?.user_id;

  it("can be claimed again only if no business has it, and never while it is someone's", async () => {
    await claimPending(db, 'own.test', 'ann');
    expect(await owner('own.test')).toBe('cy');
    await pg.exec("DELETE FROM mail0_user WHERE id IN ('cy', 'gone')");
    await claimPending(db, 'own.test', 'ann');
    await claimPending(db, 'acme.test', 'bo');
    expect([await owner('own.test'), await owner('acme.test')]).toEqual(['ann', null]);
  });
});
