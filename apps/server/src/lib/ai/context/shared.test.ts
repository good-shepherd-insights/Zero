import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../env', () => ({ env: {} }));
const recallContext = vi.fn(
  async (scope: { connectionId: string }, _i: unknown, s: { within: unknown }) =>
    `RECALL ${scope.connectionId} ${JSON.stringify(s.within)}`,
);
vi.mock('../../memory/recall', () => ({ recallContext }));
vi.mock('../../mail-providers', () => ({
  mailProviders: [
    { id: 'cloudflare', capabilities: { recall: true } },
    { id: 'imap', capabilities: { recall: false } },
  ],
}));
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../../db/schema';

const pg = new PGlite();
const db = drizzle(pg, { schema });
const { orgShareStore, otherMailboxes, setMailboxGrant, sharedLayer } = await import('./shared');

const bo = { orgId: 'biz', connectionId: 'bo-box', userId: 'bo', ourAi: true as const };
const boBilling = { ...bo, connectionId: 'bo-billing' };
const ann = { orgId: 'biz', connectionId: 'ann-box', userId: 'ann', ourAi: true as const };
const dee = { orgId: 'other', connectionId: 'dee-box', userId: 'dee', ourAi: true as const };

await pg.exec(`
  CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
  CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL DEFAULT now());
  CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, provider_id text NOT NULL DEFAULT 'cloudflare');
  CREATE TABLE mail0_mailbox_memory (connection_id text NOT NULL, key text NOT NULL, fact text NOT NULL, source text NOT NULL, updated_at timestamp NOT NULL DEFAULT now(), PRIMARY KEY (connection_id, key));
  CREATE TABLE mail0_mailbox_grant (connection_id text NOT NULL, reads_connection_id text NOT NULL, created_at timestamp NOT NULL DEFAULT now(), PRIMARY KEY (connection_id, reads_connection_id));
  CREATE TABLE mail0_org_share (organization_id text NOT NULL, connection_id text NOT NULL, kind text NOT NULL, ref text NOT NULL, shared_by text, created_at timestamp NOT NULL DEFAULT now(), PRIMARY KEY (connection_id, kind, ref));
  INSERT INTO mail0_organization_domain (domain, organization_id, mail_provider) VALUES ('acme.test', 'biz', 'cloudflare'), ('else.test', 'other', 'cloudflare');`);

beforeEach(() =>
  pg.exec(`DELETE FROM mail0_member; DELETE FROM mail0_connection; DELETE FROM mail0_mailbox_memory;
    DELETE FROM mail0_mailbox_grant; DELETE FROM mail0_org_share;
    INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('1', 'biz', 'ann', 'admin'), ('2', 'biz', 'bo', 'member'), ('3', 'other', 'dee', 'owner');
    INSERT INTO mail0_connection (id, user_id, email) VALUES ('bo-box', 'bo', 'bo@acme.test'),
      ('bo-billing', 'bo', 'billing@acme.test'), ('ann-box', 'ann', 'ann@acme.test'), ('dee-box', 'dee', 'dee@else.test');
    INSERT INTO mail0_connection (id, user_id, email, provider_id) VALUES ('bo-imap', 'bo', 'bo@gmail.test', 'imap');`),
);

describe('mailboxes AI memory cannot recall', () => {
  it('are never offered, granted or shared from', async () => {
    expect((await otherMailboxes(db, bo)).map((m) => m.id)).not.toContain('bo-imap');
    await expect(setMailboxGrant(db, bo, 'bo-imap', true)).rejects.toThrow();
    await expect(
      orgShareStore(db, { ...bo, connectionId: 'bo-imap' }).share({ kind: 'thread', ref: 't' }),
    ).rejects.toMatchObject({ reason: 'mailboxLacksFeature' });
    expect((await pg.query('SELECT * FROM mail0_org_share')).rows).toEqual([]);
  });
});

describe('reading another of my mailboxes', () => {
  it('lists only the holder’s other mailboxes, asking each time until always is set', async () => {
    expect(await otherMailboxes(db, bo)).toEqual([
      { id: 'bo-billing', email: 'billing@acme.test', always: false },
    ]);
    await setMailboxGrant(db, bo, 'bo-billing', true);
    expect(await otherMailboxes(db, bo)).toMatchObject([{ always: true }]);
    await setMailboxGrant(db, bo, 'bo-billing', false);
    expect(await otherMailboxes(db, bo)).toMatchObject([{ always: false }]);
  });

  it('reads who holds them past the database cache', () => {
    expect(otherMailboxes(db, bo).toSQL().sql).toContain('now()');
  });

  it('never grants a mailbox someone else holds', async () => {
    await expect(setMailboxGrant(db, bo, 'ann-box', true)).rejects.toThrow();
    expect((await pg.query('SELECT * FROM mail0_mailbox_grant')).rows).toEqual([]);
  });

  it('stops reading a mailbox once it changes hands, grant or not', async () => {
    await setMailboxGrant(db, bo, 'bo-billing', true);
    await pg.exec(`UPDATE mail0_connection SET user_id = 'ann' WHERE id = 'bo-billing'`);
    expect(await otherMailboxes(db, bo)).toEqual([]);
  });
});

describe('sharing with the business', () => {
  const remember = (box: string, key: string, fact: string) =>
    pg.query(
      `INSERT INTO mail0_mailbox_memory (connection_id, key, fact, source) VALUES ($1, $2, $3, 'agent')`,
      [box, key, fact],
    );

  it('gives every member’s AI what one member shares, and nothing else', async () => {
    await remember('bo-billing', 'acme-invoice', 'Invoice 1042 from Acme, $4,200, due Jan 15.');
    await remember('bo-billing', 'private', 'Bo is job hunting.');
    await orgShareStore(db, boBilling).share({ kind: 'fact', ref: 'acme-invoice' });
    await orgShareStore(db, boBilling).share({ kind: 'label', ref: 'Label_invoices' });
    const seen = await sharedLayer(db, ann, { query: 'acme invoice' });
    expect(seen).toContain('Invoice 1042');
    expect(seen).not.toContain('job hunting');
    expect(seen).toContain('RECALL bo-billing {"threads":[],"labels":["Label_invoices"]}');
    expect(await sharedLayer(db, dee, { query: 'acme invoice' })).toBe('');
  });

  it('pins a shared fact so mail can no longer rewrite it', async () => {
    await remember('bo-billing', 'acme-invoice', 'Invoice 1042.');
    await orgShareStore(db, boBilling).share({ kind: 'fact', ref: 'acme-invoice' });
    expect((await pg.query('SELECT source FROM mail0_mailbox_memory')).rows).toEqual([
      { source: 'user' },
    ]);
  });

  it('stops sharing when the member leaves the business, on unshare, and on forget', async () => {
    await remember('bo-billing', 'acme-invoice', 'Invoice 1042.');
    const store = orgShareStore(db, boBilling);
    await store.share({ kind: 'fact', ref: 'acme-invoice' });
    await pg.exec(`DELETE FROM mail0_member WHERE user_id = 'bo'`);
    expect(await sharedLayer(db, ann, { query: 'x' })).toBe('');
    await pg.exec(
      `INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('2', 'biz', 'bo', 'member')`,
    );
    await store.unshare('fact', 'acme-invoice');
    expect(await sharedLayer(db, ann, { query: 'x' })).toBe('');
    await store.share({ kind: 'fact', ref: 'acme-invoice' });
    await store.unshareFacts();
    expect(await store.list()).toEqual([]);
  });

  it('keeps a share with the business it was made for when the domain changes hands', async () => {
    await remember('bo-billing', 'acme-invoice', 'Invoice 1042.');
    await orgShareStore(db, boBilling).share({ kind: 'fact', ref: 'acme-invoice' });
    await pg.exec(`UPDATE mail0_organization_domain SET organization_id = 'other' WHERE domain = 'acme.test';
      INSERT INTO mail0_member (id, organization_id, user_id, role) VALUES ('4', 'other', 'bo', 'member')`);
    try {
      expect(await sharedLayer(db, dee, { query: 'x' })).toBe('');
    } finally {
      await pg.exec(
        `UPDATE mail0_organization_domain SET organization_id = 'biz' WHERE domain = 'acme.test'`,
      );
    }
  });

  it('refuses a mailbox outside a business and a kind not in config', async () => {
    await expect(
      orgShareStore(db, { ...bo, orgId: null }).share({ kind: 'fact', ref: 'k' }),
    ).rejects.toThrow();
    await expect(
      orgShareStore(db, bo).share({ kind: 'nope' as 'fact', ref: 'k' }),
    ).rejects.toThrow();
  });
});
