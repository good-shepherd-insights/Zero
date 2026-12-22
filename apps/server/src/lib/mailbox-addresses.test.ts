import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../db/schema';
import type { DB } from '../db';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;

vi.mock('../env', () => ({ env: { CLOUDFLARE_MAIL_SHARED_DOMAINS: 'shared.test' } }));
vi.mock('./services', () => ({ redis: () => ({}) }));
vi.mock('./server-utils', () => ({
  getZeroAgent: vi.fn(),
  withDb: <T>(run: (db: DB) => Promise<T>) => run(db),
  withFreshDb: <T>(run: (db: DB) => Promise<T>) => run(db),
}));

const { addAddress, deleteAddress, mailboxAddresses, renameAddress, setDefaultAddress } =
  await import('./mailbox-addresses');
const { createHostedMailbox, findMailboxByAddress, findMailboxesByAddress } = await import(
  './cloudflare-mail/mailboxes'
);
const { sweepExtraAddresses } = await import('./cloudflare-mail/extra-addresses');

await pg.exec(`
  CREATE TABLE mail0_user (id text PRIMARY KEY, email text NOT NULL);
  CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL);
  CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL);
  CREATE TABLE mail0_invitation (id text PRIMARY KEY, email text NOT NULL, status text NOT NULL, expires_at timestamp NOT NULL);
  CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL);
  CREATE TABLE mail0_cloudflare_mail_domain (domain text PRIMARY KEY, user_id text, state text NOT NULL, details jsonb, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());
  CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text, access_token text, refresh_token text, scope text, provider_id text NOT NULL, expires_at timestamp, created_at timestamp, updated_at timestamp);
  CREATE TABLE mail0_hosted_mailbox (address text PRIMARY KEY, connection_id text NOT NULL UNIQUE REFERENCES mail0_connection(id) ON DELETE CASCADE, domain text NOT NULL, status text NOT NULL DEFAULT 'active', daily_send_limit integer NOT NULL DEFAULT 10, monthly_send_limit integer NOT NULL DEFAULT 100, delivery_problems integer NOT NULL DEFAULT 0, payer_id text, linked_id text, linked_account text, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());
  CREATE TABLE mail0_hosted_address (address text PRIMARY KEY, connection_id text REFERENCES mail0_connection(id) ON DELETE SET NULL, name text, is_default boolean NOT NULL DEFAULT false, created_at timestamp NOT NULL, deleted_at timestamp);
  CREATE UNIQUE INDEX ON mail0_hosted_address (connection_id) WHERE is_default;
  INSERT INTO mail0_organization VALUES ('acme', 'Acme'), ('other', 'Other');
  INSERT INTO mail0_user VALUES ('ann', 'ann@acme.test'), ('bo', 'bo@acme.test'), ('gone', 'gone@acme.test');
  INSERT INTO mail0_invitation VALUES ('i1', 'new@acme.test', 'pending', now() + interval '1 day'), ('i2', 'late@acme.test', 'pending', now() - interval '1 day');
  INSERT INTO mail0_organization_domain VALUES ('acme.test', 'acme', 'cloudflare'), ('acme-two.test', 'acme', 'cloudflare'),
    ('mail.acme.test', 'acme', 'cloudflare'), ('soon.test', 'acme', 'cloudflare'), ('cold.test', 'acme', 'aiinbx'), ('other.test', 'other', 'cloudflare');
  INSERT INTO mail0_cloudflare_mail_domain (domain, state, details) VALUES ('acme.test', 'live', null), ('acme-two.test', 'live', null),
    ('mail.acme.test', 'live', '{"subdomain": true}'), ('soon.test', 'pending', null), ('cold.test', 'live', null), ('other.test', 'live', null);`);

beforeEach(() =>
  pg.exec(`DELETE FROM mail0_hosted_address; DELETE FROM mail0_connection; DELETE FROM mail0_member;
    INSERT INTO mail0_member VALUES ('1', 'acme', 'ann', 'owner'), ('2', 'acme', 'bo', 'member'), ('3', 'other', 'cy', 'owner');
    INSERT INTO mail0_connection (id, user_id, email, name, provider_id) VALUES ('ann-work', 'ann', 'ann@acme.test', 'Ann', 'cloudflare'),
      ('bo-work', 'bo', 'bo@acme.test', 'Bo', 'cloudflare'), ('bo-typed', 'bo', 'typed@acme.test', null, 'imap'), ('ann-cold', 'ann', 'ann@cold.test', null, 'aiinbx');
    INSERT INTO mail0_hosted_mailbox (address, connection_id, domain) VALUES ('ann@acme.test', 'ann-work', 'acme.test'),
      ('bo@acme.test', 'bo-work', 'acme.test'), ('ann@cold.test', 'ann-cold', 'cold.test');`),
);
afterAll(() => pg.close());

const add = (address: string, connectionId = 'bo-work', viewerId = 'ann', name = '') =>
  addAddress(db, { connectionId, viewerId, address, name });
const input = (address: string, viewerId = 'ann') => ({
  connectionId: 'bo-work',
  viewerId,
  address,
});
const listed = async (viewerId = 'bo') =>
  (await mailboxAddresses(db, { connectionId: 'bo-work', viewerId })).extras;

describe('who may do what', () => {
  it('lets owners and admins decide the addresses, and the holder only look and pick the default', async () => {
    await expect(add('sales@acme.test', 'bo-work', 'bo')).rejects.toMatchObject({
      reason: 'notDomainMember',
    });
    await add('sales@acme.test', 'bo-work', 'ann', 'Acme Sales');
    for (const run of [renameAddress, deleteAddress])
      await expect(run(db, { ...input('sales@acme.test', 'bo'), name: 'x' })).rejects.toMatchObject(
        { reason: 'notDomainMember' },
      );
    await setDefaultAddress(db, input('sales@acme.test', 'bo'));
    expect(await mailboxAddresses(db, { connectionId: 'bo-work', viewerId: 'bo' })).toEqual({
      main: { email: 'bo@acme.test', name: 'Bo' },
      business: 'Acme',
      extras: [{ email: 'sales@acme.test', name: 'Acme Sales', isDefault: true }],
      limit: 10,
      // Not the one still connecting, another provider's, or one where each address needs a route.
      domains: ['acme-two.test', 'acme.test'],
      canManage: false,
    });
    // Which one new mail goes out from is the holder's choice, not the business's.
    await expect(setDefaultAddress(db, input('bo@acme.test', 'ann'))).rejects.toMatchObject({
      reason: 'mailboxNotFound',
    });
    expect((await listed()).map((e) => e.isDefault)).toEqual([true]);
  });

  it("shows a mailbox to nobody else, and never lets admins into a member's own login", async () => {
    for (const [connectionId, viewerId] of [
      ['bo-work', 'cy'],
      ['ann-work', 'bo'],
      ['bo-typed', 'ann'],
      ['none', 'ann'],
    ] as const) {
      const asked = { connectionId, viewerId };
      await expect(mailboxAddresses(db, asked)).rejects.toMatchObject({
        reason: 'mailboxNotFound',
      });
      await expect(
        setDefaultAddress(db, { ...asked, address: 'sales@acme.test' }),
      ).rejects.toMatchObject({ reason: 'mailboxNotFound' });
    }
  });
});

describe('which addresses', () => {
  it("takes only the business's own live domains, on a provider that has extra addresses", async () => {
    for (const address of ['x@other.test', 'x@soon.test', 'x@mail.acme.test', 'x@shared.test'])
      await expect(add(address)).rejects.toMatchObject({ reason: 'domainNotBusiness' });
    await expect(add('x@cold.test', 'ann-cold')).rejects.toMatchObject({
      reason: 'oneAddressOnly',
    });
    await add('bo@acme-two.test');
  });

  it("refuses a mailbox's, a sign-in's, an invited person's and another extra address", async () => {
    await add('sales@acme.test', 'ann-work');
    for (const taken of ['gone@acme.test', 'new@acme.test'])
      await expect(add(taken)).rejects.toMatchObject({ reason: 'addressTaken' });
    // Names the mailbox that has it, once it is one of the business's own.
    for (const address of ['ann@acme.test', 'sales@acme.test'])
      await expect(add(address)).rejects.toMatchObject({
        reason: 'addressOnMailbox',
        params: { address, mailbox: 'ann@acme.test' },
      });
    await pg.exec("UPDATE mail0_connection SET user_id = 'cy' WHERE id = 'ann-work'");
    await expect(add('sales@acme.test')).rejects.toMatchObject({ reason: 'addressTaken' });
    await add('late@acme.test');
    const opened = { userId: 'bo', domain: 'acme.test', name: null } as const;
    await expect(
      createHostedMailbox(db, { ...opened, address: 'Sales@acme.test', providerId: 'cloudflare' }),
    ).rejects.toMatchObject({ reason: 'addressTaken' });
  });

  it('stops at the plan’s number, the main address included', async () => {
    for (let i = 1; i < 10; i++) await add(`a${i}@acme.test`);
    await expect(add('a10@acme.test')).rejects.toMatchObject({ reason: 'addressLimit' });
    await deleteAddress(db, input('a1@acme.test'));
    await add('a10@acme.test');
  });

  it('holds a deleted address for its own mailbox, then frees it', async () => {
    await add('sales@acme.test', 'bo-work', 'ann', 'Acme Sales');
    await setDefaultAddress(db, input('sales@acme.test', 'bo'));
    await deleteAddress(db, input('sales@acme.test'));
    expect(await listed()).toEqual([]);
    await expect(deleteAddress(db, input('sales@acme.test'))).rejects.toMatchObject({
      reason: 'addressNotFound',
    });
    await expect(add('sales@acme.test', 'ann-work')).rejects.toMatchObject({
      reason: 'addressTaken',
    });
    await add('sales@acme.test');
    expect(await listed()).toEqual([{ email: 'sales@acme.test', name: null, isDefault: false }]);

    await deleteAddress(db, input('sales@acme.test'));
    await sweepExtraAddresses(db);
    await expect(add('sales@acme.test', 'ann-work')).rejects.toMatchObject({
      reason: 'addressTaken',
    });
    await pg.exec("UPDATE mail0_hosted_address SET deleted_at = now() - interval '31 days'");
    await add('sales@acme.test', 'ann-work');
  });

  it('holds the addresses of a removed mailbox too, from the sweep that finds them', async () => {
    await add('sales@acme.test', 'bo-work', 'ann', 'Bo Sales');
    await pg.exec("DELETE FROM mail0_connection WHERE id = 'bo-work'");
    const refused = { reason: 'addressTaken' };
    await expect(add('sales@acme.test', 'ann-work')).rejects.toMatchObject(refused);
    await sweepExtraAddresses(db);
    await expect(add('sales@acme.test', 'ann-work')).rejects.toMatchObject(refused);
    const { rows } = await pg.query('SELECT name, deleted_at FROM mail0_hosted_address');
    expect(rows).toEqual([{ name: null, deleted_at: expect.any(Date) }]);
    await pg.exec("UPDATE mail0_hosted_address SET deleted_at = now() - interval '31 days'");
    await sweepExtraAddresses(db);
    expect((await pg.query('SELECT * FROM mail0_hosted_address')).rows).toEqual([]);
  });
});

it('keeps one default, and goes back to the main address', async () => {
  await add('a@acme.test');
  await add('b@acme.test');
  await setDefaultAddress(db, input('a@acme.test', 'bo'));
  await setDefaultAddress(db, input('b@acme.test', 'bo'));
  const defaults = async () => (await listed()).filter((e) => e.isDefault).map((e) => e.email);
  expect(await defaults()).toEqual(['b@acme.test']);
  await setDefaultAddress(db, input('bo@acme.test', 'bo'));
  expect(await defaults()).toEqual([]);
  await expect(setDefaultAddress(db, input('ann@acme.test', 'bo'))).rejects.toMatchObject({
    reason: 'addressNotFound',
  });
});

it('stays with the mailbox when it passes to someone else', async () => {
  await add('sales@acme.test');
  await pg.exec("UPDATE mail0_connection SET user_id = 'ann' WHERE id = 'bo-work'");
  expect((await listed('ann')).map((e) => e.email)).toEqual(['sales@acme.test']);
  await expect(listed('bo')).rejects.toMatchObject({ reason: 'mailboxNotFound' });
});

it('receives at an address in use; a bounce of one deleted since still finds its mailbox', async () => {
  await add('sales@acme.test');
  const found = [{ address: 'sales@acme.test', connectionId: 'bo-work' }];
  const query = findMailboxesByAddress(db, ['sales@acme.test'], 'cloudflare');
  expect(await query).toEqual(found);
  // Hyperdrive caches no read that uses now(): a new address receives at once.
  expect(query.toSQL().sql.match(/now\(\)/g)).toHaveLength(2);
  expect(await findMailboxesByAddress(db, ['sales@acme.test'], 'aiinbx')).toEqual([]);
  await deleteAddress(db, input('sales@acme.test'));
  expect(await findMailboxesByAddress(db, ['sales@acme.test'])).toEqual([]);
  expect(await findMailboxByAddress(db, 'Sales@acme.test')).toEqual({ connectionId: 'bo-work' });
  expect(await findMailboxByAddress(db, 'nobody@acme.test')).toBeUndefined();
});
