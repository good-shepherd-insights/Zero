import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import type { DB } from '../../db';

const pg = new PGlite();
const db = drizzle(pg, { schema }) as unknown as DB;
const told: string[] = [];

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/services', () => ({ redis: () => ({}) }));
vi.mock('../../lib/server-utils', () => ({
  getZeroAgent: vi.fn(),
  getZeroDB: vi.fn(),
  findOpenConnection: vi.fn(),
  getZeroSocketAgent: async (id: string) => ({
    broadcastChatMessage: () => void told.push(id),
  }),
  withDb: <T>(run: (db: DB) => Promise<T>) => run(db),
  withFreshDb: <T>(run: (db: DB) => Promise<T>) => run(db),
}));

const { teamRouter } = await import('./team');
const { findOpenConnection, getZeroAgent } = await import('../../lib/server-utils');
const as = (id: string) => teamRouter.createCaller({ sessionUser: { id } } as never);
const status = async () =>
  (
    await pg.query<{ status: string; problems: number }>(
      "SELECT status, (SELECT count(*)::int FROM mail0_hosted_delivery_event e WHERE e.connection_id = m.connection_id) AS problems FROM mail0_hosted_mailbox m WHERE connection_id = 'bo-box'",
    )
  ).rows[0];

beforeAll(async () => {
  await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL, slug text NOT NULL, logo text, metadata text, signature text, created_at timestamp NOT NULL DEFAULT now(), postal_address text);
    CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, name text, picture text, access_token text, refresh_token text, scope text NOT NULL DEFAULT '', provider_id text NOT NULL, expires_at timestamp NOT NULL DEFAULT now(), created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now(), mail_type text);
    CREATE TABLE mail0_hosted_delivery_event (event_id text PRIMARY KEY, created_at timestamp NOT NULL, connection_id text);
    CREATE TABLE mail0_hosted_mailbox (address text PRIMARY KEY, connection_id text NOT NULL UNIQUE, domain text NOT NULL, status text NOT NULL DEFAULT 'active', daily_send_limit integer NOT NULL DEFAULT 10, monthly_send_limit integer NOT NULL DEFAULT 100, delivery_problems integer NOT NULL DEFAULT 0, created_at timestamp NOT NULL DEFAULT now(), updated_at timestamp NOT NULL DEFAULT now());
    CREATE TABLE mail0_user (id text PRIMARY KEY, name text, email text NOT NULL, email_verified boolean, image text, default_connection_id text, custom_prompt text, phone_number text, phone_number_verified boolean, created_at timestamp, updated_at timestamp);
    CREATE TABLE mail0_hosted_address (address text PRIMARY KEY, connection_id text, name text, is_default boolean NOT NULL DEFAULT false, created_at timestamp NOT NULL DEFAULT now(), deleted_at timestamp);
    INSERT INTO mail0_hosted_address (address, connection_id) VALUES ('sales@acme.test', 'bo-box');
    INSERT INTO mail0_organization (id, name, slug) VALUES ('biz', 'acme.test', 'acme.test'), ('other', 'else.test', 'else.test');
    INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('acme.test', 'biz', 'cloudflare'), ('else.test', 'other', 'cloudflare');
    INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'admin'), ('2', 'biz', 'bo', 'member'), ('3', 'biz', 'cy', 'member'), ('4', 'other', 'dee', 'owner'), ('5', 'biz', 'ed', 'admin'), ('6', 'biz', 'oz', 'owner'), ('7', 'biz', 'bea', 'billing');
    INSERT INTO mail0_connection (id, user_id, email, provider_id) VALUES ('bo-box', 'bo', 'bo@acme.test', 'cloudflare');
    INSERT INTO mail0_hosted_mailbox (address, connection_id, domain) VALUES ('bo@acme.test', 'bo-box', 'acme.test');`);
});

beforeEach(async () => {
  told.length = 0;
  await pg.exec("UPDATE mail0_hosted_mailbox SET status = 'suspended'");
  await pg.exec(
    "DELETE FROM mail0_hosted_delivery_event; INSERT INTO mail0_hosted_delivery_event VALUES ('e1', now(), 'bo-box'), ('e2', now(), 'bo-box')",
  );
});

afterAll(() => pg.close());

describe('team.reactivateMailbox', () => {
  it('lets an admin of the business that holds it reactivate it', async () => {
    expect(await as('ann').reactivateMailbox({ connectionId: 'bo-box' })).toBe(true);
    expect(await status()).toEqual({ status: 'active', problems: 0 });
    // The mailbox's open clients are told its send status changed.
    await vi.waitFor(() => expect(told).toEqual(['bo-box']));
  });

  it('lets an admin reactivate their own, so a business with one admin is never stuck', async () => {
    await pg.exec("UPDATE mail0_connection SET user_id = 'ann' WHERE id = 'bo-box'");
    try {
      expect(await as('ann').reactivateMailbox({ connectionId: 'bo-box' })).toBe(true);
    } finally {
      await pg.exec("UPDATE mail0_connection SET user_id = 'bo' WHERE id = 'bo-box'");
    }
  });

  it("refuses an admin of another business: only the mailbox's own business counts", async () => {
    // dee owns `other` (else.test); bo's mailbox is on acme.test, held by `biz`.
    await expect(as('dee').reactivateMailbox({ connectionId: 'bo-box' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await status()).toEqual({ status: 'suspended', problems: 2 });
  });

  it('refuses the holder: a suspended sender cannot lift its own suspension', async () => {
    await expect(as('bo').reactivateMailbox({ connectionId: 'bo-box' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await status()).toEqual({ status: 'suspended', problems: 2 });
  });

  it('refuses anyone else, and a mailbox that does not exist', async () => {
    const refused: [user: string, connectionId: string][] = [
      ['cy', 'bo-box'], // a member, not an admin
      ['stranger', 'bo-box'],
      ['ann', 'missing'],
    ];
    for (const [user, connectionId] of refused)
      await expect(as(user).reactivateMailbox({ connectionId })).rejects.toMatchObject({
        code: 'FORBIDDEN',
      });
    expect(await status()).toEqual({ status: 'suspended', problems: 2 });
  });

  it('returns false and changes nothing when the mailbox is not suspended', async () => {
    await pg.exec("UPDATE mail0_hosted_mailbox SET status = 'active'");
    expect(await as('ann').reactivateMailbox({ connectionId: 'bo-box' })).toBe(false);
    expect(told).toEqual([]);
    expect(await status()).toEqual({ status: 'active', problems: 2 });
  });
});

describe('team.get, paused mailboxes', () => {
  // Here only: a removal below counts on this table missing.
  beforeAll(() =>
    pg.exec(
      'CREATE TABLE mail0_handover (connection_id text PRIMARY KEY, organization_id text, removed_user_id text, created_at timestamp NOT NULL DEFAULT now())',
    ),
  );
  afterAll(() => pg.exec('DROP TABLE mail0_handover'));

  // The business as Better Auth answers it.
  const get = async (id: string) => {
    vi.mocked(findOpenConnection).mockResolvedValue({ email: 'x@acme.test' } as never);
    const { rows } = await pg.query<{ userId: string }>(
      `SELECT id, role, user_id AS "userId" FROM mail0_member WHERE organization_id = 'biz'`,
    );
    const members = rows.map((row) => ({ ...row, user: { name: row.userId, email: '' } }));
    const getFullOrganization = async () => ({ id: 'biz', name: 'b', members, invitations: [] });
    const team = await teamRouter
      .createCaller({
        sessionUser: { id },
        c: { var: { auth: { api: { getFullOrganization } } }, req: { raw: {} } },
      } as never)
      .get();
    return {
      paused: team?.paused,
      by: team?.members.flatMap((m) => m.pausedMailboxes.map((box) => [m.name, box])),
    };
  };

  it('tells the owner and admins whose mailbox is paused, and by what rule', async () => {
    const seen = { paused: { problems: 5, days: 14 }, by: [['bo', 'bo-box']] };
    expect(await get('oz')).toEqual(seen);
    expect(await get('ann')).toEqual(seen);
    await pg.exec("UPDATE mail0_hosted_mailbox SET status = 'active'");
    expect(await get('ann')).toEqual({ paused: undefined, by: [] });
  });

  it('tells no one else, the holder included', async () => {
    for (const id of ['bo', 'cy', 'bea'])
      expect(await get(id)).toEqual({ paused: undefined, by: [] });
  });

  it("leaves out another business's paused mailbox, also one its own member holds", async () => {
    await pg.exec(`INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('8', 'other', 'bo', 'member');
      INSERT INTO mail0_connection (id, user_id, email, provider_id) VALUES ('dee-box', 'dee', 'dee@else.test', 'cloudflare'), ('bo-else', 'bo', 'bo@else.test', 'cloudflare');
      INSERT INTO mail0_hosted_mailbox (address, connection_id, domain, status) VALUES ('dee@else.test', 'dee-box', 'else.test', 'suspended'), ('bo@else.test', 'bo-else', 'else.test', 'suspended');`);
    try {
      expect((await get('ann')).by).toEqual([['bo', 'bo-box']]);
    } finally {
      await pg.exec(`DELETE FROM mail0_member WHERE id = '8';
        DELETE FROM mail0_connection WHERE id IN ('dee-box', 'bo-else');
        DELETE FROM mail0_hosted_mailbox WHERE connection_id IN ('dee-box', 'bo-else');`);
    }
  });
});

it("invites nobody to a mailbox's extra address", async () => {
  await expect(
    as('ann').invite({
      organizationId: 'biz',
      localPart: 'sales',
      domain: 'acme.test',
      name: 'Sal',
      sendTo: 'sal@else.test',
      role: 'member',
    }),
  ).rejects.toMatchObject({ reason: 'addressTaken' });
});

it('lets only the owner invite an admin, before anything is looked up or sent', async () => {
  const invite = (by: string, role: 'member' | 'admin') =>
    as(by).invite({
      organizationId: 'biz',
      localPart: 'newbie',
      domain: 'acme.test',
      name: 'New',
      sendTo: 'new@else.test',
      role,
    });
  await expect(invite('ann', 'admin')).rejects.toMatchObject({
    code: 'FORBIDDEN',
    reason: 'ownerOnlyChangesAdmin',
  });
  // Past that check, both fail on the inviter having no mailbox on the domain.
  const noMailbox = { reason: 'inviteFromOwnAddress' };
  await expect(invite('ann', 'member')).rejects.toMatchObject(noMailbox);
  await expect(invite('oz', 'admin')).rejects.toMatchObject(noMailbox);
  expect(getZeroAgent).not.toHaveBeenCalled();
});

describe('team.remove', () => {
  it('refuses an admin removing another admin: only the owner may', async () => {
    await expect(as('ann').remove({ organizationId: 'biz', memberId: '5' })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      reason: 'ownerOnlyChangesAdmin',
    });
    // The owner passes that check (it fails later here, on tables this test doesn't make).
    await expect(
      as('oz').remove({ organizationId: 'biz', memberId: '5' }),
    ).rejects.not.toMatchObject({
      code: 'FORBIDDEN',
    });
  });

  it('refuses an admin demoting or promoting an admin, so demote-then-remove is closed too', async () => {
    const owner = { code: 'FORBIDDEN', reason: 'ownerOnlyChangesAdmin' };
    await expect(
      as('ann').updateRole({ organizationId: 'biz', memberId: '5', role: 'member' }),
    ).rejects.toMatchObject(owner);
    await expect(
      as('ann').updateRole({ organizationId: 'biz', memberId: '3', role: 'admin' }),
    ).rejects.toMatchObject(owner);
  });
});

describe('the organization signature', () => {
  const saved = async () =>
    (
      await pg.query<{ id: string; signature: string | null }>(
        'SELECT id, signature FROM mail0_organization ORDER BY id',
      )
    ).rows.map((row) => row.signature);

  it('is written by an owner or admin, cleaned, and only for their own organization', async () => {
    for (const user of ['bo', 'bea', 'dee', 'stranger'])
      await expect(
        as(user).setSignature({ organizationId: 'biz', html: '<p>Mine</p>' }),
      ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await saved()).toEqual([null, null]);

    await as('oz').setSignature({ organizationId: 'biz', html: '<p>Owner</p>' });
    await as('ann').setSignature({
      organizationId: 'biz',
      html: '<p style="margin:0;color:red">Acme</p><script>alert(1)</script>',
    });
    // Measured once cleaned, when each & is written as &amp;; the other is refused uncleaned.
    for (const html of ['&'.repeat(60_000), `<script>${'x'.repeat(400_000)}</script>`])
      await expect(as('ann').setSignature({ organizationId: 'biz', html })).rejects.toMatchObject({
        reason: 'signaturesTooLarge',
      });
    expect(await saved()).toEqual(['<p style="margin:0">Acme</p>', null]);
  });

  it('is shown to members of the mailbox’s organization, who cannot edit it', async () => {
    // Billing first, so that bo is a plain member again afterwards.
    for (const role of ['billing', 'member']) {
      await pg.query("UPDATE mail0_member SET role = $1 WHERE user_id = 'bo'", [role]);
      expect(await as('bo').signatures()).toEqual([
        {
          connectionId: 'bo-box',
          organizationId: 'biz',
          name: 'acme.test',
          html: '<p style="margin:0">Acme</p>',
          canEdit: false,
        },
      ]);
    }
    expect(await as('dee').signatures()).toEqual([]);
  });

  it('is none again once emptied', async () => {
    await as('ann').setSignature({ organizationId: 'biz', html: '<p style="margin:0"></p>' });
    expect(await saved()).toEqual([null, null]);
  });
});

describe('the mailbox an invite is sent from', () => {
  const sentFrom = async (open: string | undefined, answer?: object) => {
    vi.mocked(getZeroAgent).mockClear();
    vi.mocked(getZeroAgent).mockResolvedValue({ create: async () => answer } as never);
    vi.mocked(findOpenConnection).mockResolvedValue(open ? ({ id: open } as never) : undefined);
    const auth = {
      api: {
        createInvitation: async () => ({
          id: `inv-${open}`,
          expiresAt: new Date(Date.now() + 864e5),
        }),
      },
    };
    await teamRouter
      .createCaller({
        sessionUser: { id: 'oz', name: 'Oz' },
        c: { var: { auth }, req: { raw: { headers: new Headers() } } },
      } as never)
      .invite({
        organizationId: 'biz',
        localPart: 'newbie',
        domain: 'acme.test',
        name: 'New',
        sendTo: 'new@else.test',
        role: 'member',
      });
    return vi.mocked(getZeroAgent).mock.calls[0]?.[0];
  };

  beforeAll(() =>
    pg.exec(`CREATE TABLE mail0_invitation (id text PRIMARY KEY, organization_id text NOT NULL, email text NOT NULL, role text, status text NOT NULL, expires_at timestamp NOT NULL, created_at timestamp NOT NULL DEFAULT now(), inviter_id text, send_to text, name text);
      INSERT INTO mail0_connection (id, user_id, email, provider_id, created_at) VALUES
        ('oz-new', 'oz', 'oz2@acme.test', 'cloudflare', now()),
        ('oz-old', 'oz', 'oz@acme.test', 'cloudflare', now() - interval '1 day'),
        ('oz-away', 'oz', 'oz@else.test', 'cloudflare', now() - interval '2 days'),
        ('oz-mid', 'oz', 'oz3@acme.test', 'cloudflare', now() - interval '12 hours')`),
  );

  it("is the inviter's open one when it is on the business's domain", async () => {
    expect(await sentFrom('oz-mid')).toBe('oz-mid');
  });

  it('is the one opened first there otherwise, whatever order the database keeps', async () => {
    expect(await sentFrom('oz-away')).toBe('oz-old');
    expect(await sentFrom(undefined)).toBe('oz-old');
  });

  it('says so when it could not send the invite', async () => {
    await expect(sentFrom('oz-mid', { notSent: 'dayLimit' })).rejects.toMatchObject({
      reason: 'dayLimit',
    });
  });
});
