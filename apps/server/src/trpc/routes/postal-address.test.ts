import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL, postal_address text);
  CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL);
  CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL);
  CREATE TABLE mail0_hosted_mailbox (address text PRIMARY KEY, connection_id text NOT NULL, payer_id text);
  CREATE TABLE mail0_outreach_opt_out (organization_id text NOT NULL, address text NOT NULL, reason text NOT NULL, created_at timestamp NOT NULL, PRIMARY KEY (organization_id, address));
  INSERT INTO mail0_outreach_opt_out VALUES ('acme', 'lee@example.com', 'unsubscribe', now()), ('other', 'kim@example.com', 'unsubscribe', now());
  INSERT INTO mail0_hosted_mailbox VALUES ('ann@acme.test', 'box-ann', NULL), ('ann@gmail.com', 'paid-by-other', 'other');
  INSERT INTO mail0_organization VALUES ('acme', 'Example Comfort'), ('other', 'Example Roofing');
  INSERT INTO mail0_member VALUES ('1', 'acme', 'ann', 'owner'), ('2', 'acme', 'bo', 'member'), ('3', 'other', 'cy', 'owner'), ('4', 'acme', 'eve', 'billing'), ('5', 'acme', 'al', 'admin');
  INSERT INTO mail0_organization_domain VALUES ('acme.test', 'acme');`);
afterAll(() => pg.close());

const outreach = vi.fn(async (..._args: unknown[]) => ({ done: undefined }));
const companies: Record<string, string> = { ann: 'acme', cy: 'other' };
let mailbox = {
  id: 'box-ann',
  userId: 'ann',
  email: 'ann@acme.test',
  providerId: 'aiinbx',
  mailType: null,
};
vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/server-timing', () => ({
  withServerTiming: (_c: unknown, _name: string, run: () => unknown) => run(),
}));
vi.mock('../../lib/zitadel', async (original) => ({
  ...(await original<object>()),
  companyOf: async (_db: DB, id: string) =>
    companies[id] ? { organizationId: companies[id] } : null,
}));
vi.mock('../../lib/server-utils', () => ({
  getActiveConnection: async () => mailbox,
  withFreshDb: (run: (db: DB) => unknown) => run(db),
  getZeroAgent: async () => ({ outreach }),
}));

const { sendingRouter } = await import('./sending');
const as = (userId: string, email: string, providerId = 'aiinbx', id = `box-${userId}`) => {
  mailbox = { ...mailbox, id, userId, email, providerId };
  return sendingRouter.createCaller({
    sessionUser: { id: userId },
    c: { res: new Response(), var: {} },
  } as never);
};
const addresses = async () =>
  Object.fromEntries(
    (
      await pg.query<{ id: string; postal_address: string | null }>(
        'SELECT id, postal_address FROM mail0_organization',
      )
    ).rows.map((row) => [row.id, row.postal_address]),
  );
const address = '100 Example Street, Baltimore, MD 21230';

beforeEach(() => pg.exec('UPDATE mail0_organization SET postal_address = NULL'));

describe('the postal address under marketing email', () => {
  it("is the business's that owns the mailbox's domain, for owners to change", async () => {
    const owner = as('ann', 'ann@acme.test');
    expect(await owner.postalAddress()).toEqual({ address: null, canEdit: true });
    await owner.setPostalAddress({ address: ` ${address} ` });
    expect(await owner.postalAddress()).toEqual({ address, canEdit: true });
    expect(await addresses()).toEqual({ acme: address, other: null });
  });

  it("is the person's company's for an address on no business's domain", async () => {
    await as('cy', 'cy@gmail.com').setPostalAddress({ address });
    expect(await addresses()).toEqual({ acme: null, other: address });
  });

  it("is the paying business's for a linked account, which its own members change", async () => {
    const ann = as('ann', 'ann@gmail.com', 'aiinbxLinked', 'paid-by-other');
    await expect(ann.setPostalAddress({ address })).rejects.toThrow('ownersAndAdminsOnly');
    await as('cy', 'cy@gmail.com', 'aiinbxLinked', 'paid-by-other').setPostalAddress({ address });
    expect(await addresses()).toEqual({ acme: null, other: address });
  });

  it.each(['bo', 'eve'])('is read, not changed, by %s, who runs nothing', async (id) => {
    const member = as(id, `${id}@acme.test`);
    expect(await member.postalAddress()).toEqual({ address: null, canEdit: false });
    await expect(member.setPostalAddress({ address })).rejects.toThrow('ownersAndAdminsOnly');
    expect(await addresses()).toEqual({ acme: null, other: null });
  });

  it('is not there for a business mailbox, or for someone without a company', async () => {
    for (const caller of [
      () => as('ann', 'ann@acme.test', 'cloudflare'),
      () => as('dee', 'dee@gmail.com'),
    ]) {
      expect(await caller().postalAddress()).toBeNull();
      await expect(caller().setPostalAddress({ address })).rejects.toThrow('ownersAndAdminsOnly');
    }
    expect(await addresses()).toEqual({ acme: null, other: null });
  });

  it('has the same people behind it who change rules for the whole business', async () => {
    const managed = async (...who: Parameters<typeof as>) => {
      await as(...who).deleteRule({ id: 'r' });
      return outreach.mock.lastCall?.[2];
    };
    expect(await managed('ann', 'ann@acme.test')).toBe(true);
    expect(await managed('al', 'al@acme.test')).toBe(true);
    expect(await managed('bo', 'bo@acme.test')).toBe(false);
    expect(await managed('eve', 'eve@acme.test')).toBe(false);
    expect(await managed('cy', 'cy@gmail.com')).toBe(true);
    expect(await managed('dee', 'dee@gmail.com')).toBe(false);
    expect(await managed('ann', 'ann@gmail.com', 'aiinbxLinked', 'paid-by-other')).toBe(false);
  });

  it('cannot be blank', async () => {
    await expect(
      as('ann', 'ann@acme.test').setPostalAddress({ address: '  ' }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});

describe('who won’t get a marketing email', () => {
  const emails = ['Lee <Lee@Example.com>', 'kim@example.com', 'jo@example.com'];
  const asked = (caller: ReturnType<typeof as>) =>
    caller.optedOut({ connectionId: mailbox.id, emails });

  it('is named as written, from the business’s own list', async () => {
    expect(await asked(as('ann', 'ann@acme.test'))).toEqual(['Lee <Lee@Example.com>']);
    expect(await asked(as('cy', 'cy@gmail.com'))).toEqual(['kim@example.com']);
  });

  it('is nobody for business email', async () => {
    expect(await asked(as('ann', 'ann@acme.test', 'cloudflare'))).toEqual([]);
  });
});
