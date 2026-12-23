import {
  attachDomain,
  businessDomains,
  businessMailboxes,
  colleaguePhotos,
  deleteAccountWithoutMail,
  findBusiness,
  holdMailboxes,
  inviteOpen,
  takeOverMailbox,
  teamsGuard,
  teamsPlugin,
} from '.';
import type { ProviderCapabilities } from '../mail-providers/types';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { describe, expect, it, vi } from 'vitest';
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import * as schema from '../../db/schema';
import { betterAuth } from 'better-auth';
import type { DB } from '../../db';

const makeAuth = () =>
  betterAuth({
    baseURL: 'http://auth.test',
    secret: 'test-secret-test-secret-test-secret',
    database: memoryAdapter({
      user: [],
      session: [],
      account: [],
      verification: [],
      organization: [],
      member: [],
      invitation: [],
    }),
    emailAndPassword: { enabled: true },
    plugins: [teamsPlugin()],
    hooks: { before: teamsGuard },
  });

describe('teams', () => {
  it('lets the server make a business but refuses browsers that try', async () => {
    const auth = makeAuth();
    const signUp = await auth.api.signUpEmail({
      body: { email: 'owner@acme.test', password: 'password123', name: 'Owner' },
      asResponse: true,
    });
    const cookie = signUp.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
    const { user } = (await signUp.json()) as { user: { id: string } };

    const fromBrowser = await auth.handler(
      new Request('http://auth.test/api/auth/organization/create', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', origin: 'http://auth.test' },
        body: JSON.stringify({ name: 'acme.test', slug: 'acme.test' }),
      }),
    );
    expect(fromBrowser.status).toBe(403);
    // Same browser, another endpoint: the 403 above is the guard, not the request.
    const session = await auth.handler(
      new Request('http://auth.test/api/auth/get-session', { headers: { cookie } }),
    );
    expect(session.status).toBe(200);

    const org = await auth.api.createOrganization({
      body: { name: 'acme.test', slug: 'acme.test', userId: user.id },
    });
    expect(org?.slug).toBe('acme.test');

    const invite = await auth.api.createInvitation({
      headers: new Headers({ cookie }),
      body: { organizationId: org!.id, email: 'sam@acme.test', role: 'member' },
    });
    const days = (new Date(invite.expiresAt).getTime() - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(7);

    for (const path of [
      'invite-member',
      'remove-member',
      'leave',
      'update-member-role',
      'cancel-invitation',
      'set-active',
    ]) {
      const direct = await auth.handler(
        new Request(`http://auth.test/api/auth/organization/${path}`, {
          method: 'POST',
          headers: { cookie, 'content-type': 'application/json', origin: 'http://auth.test' },
          body: JSON.stringify({
            organizationId: org!.id,
            email: 'x@gmail.test',
            role: 'member',
            memberIdOrEmail: 'x',
          }),
        }),
      );
      expect(direct.status, path).toBe(403);
    }
    for (const path of ['list', 'get-full-organization']) {
      const read = await auth.handler(
        new Request(`http://auth.test/api/auth/organization/${path}`, { headers: { cookie } }),
      );
      expect(read.status, path).toBe(403);
    }

    const accept = await auth.handler(
      new Request('http://auth.test/api/auth/organization/accept-invitation', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', origin: 'http://auth.test' },
        body: JSON.stringify({ invitationId: invite.id }),
      }),
    );
    expect(accept.status).toBe(403);
  });

  it('keeps an invite open only for its own unfinished join', () => {
    const later = new Date(Date.now() + 60_000);
    const pending = { status: 'pending', expiresAt: later };
    const accepted = { status: 'accepted', expiresAt: later };
    const made = { emailVerified: true };
    expect(inviteOpen(pending, {})).toBe(true);
    expect(inviteOpen(pending, { account: made })).toBe(true);
    expect(inviteOpen(accepted, { account: made })).toBe(true);
    // Registered by someone else before the invitee joined.
    expect(inviteOpen(pending, { account: { emailVerified: false } })).toBe(false);
    expect(inviteOpen(accepted, { account: made, mailbox: {} })).toBe(false);
    expect(inviteOpen(accepted, {})).toBe(false);
    expect(inviteOpen({ status: 'canceled', expiresAt: later }, {})).toBe(false);
    expect(inviteOpen({ status: 'pending', expiresAt: new Date(0) }, {})).toBe(false);
  });

  it("deletes a removed member's account only while it holds no mailbox or membership", async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_user (id text PRIMARY KEY, email_verified boolean NOT NULL, created_at timestamp NOT NULL);
      CREATE TABLE mail0_session (id text PRIMARY KEY, user_id text REFERENCES mail0_user(id) ON DELETE CASCADE);
      CREATE TABLE mail0_account (id text PRIMARY KEY, provider_id text, user_id text REFERENCES mail0_user(id) ON DELETE CASCADE);
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text REFERENCES mail0_user(id) ON DELETE CASCADE);
      CREATE TABLE mail0_member (id text PRIMARY KEY, user_id text REFERENCES mail0_user(id) ON DELETE CASCADE);`);
    const db = drizzle(pg) as unknown as DB;
    const hour = 3600;
    const stray = async (id: string, hoursOld = 2, verified = false, holds?: string) => {
      // Dates as the app writes them, not the test database's local now().
      await pg.query(`INSERT INTO mail0_user VALUES ($1, $2, $3)`, [
        id,
        verified,
        new Date(Date.now() - hoursOld * hour * 1000).toISOString(),
      ]);
      await pg.query(`INSERT INTO mail0_account VALUES ($1, 'credential', $2)`, [`c-${id}`, id]);
      if (holds === 'google')
        await pg.query(`INSERT INTO mail0_account VALUES ($1, 'google', $2)`, [`g-${id}`, id]);
      else if (holds) await pg.query(`INSERT INTO mail0_${holds} VALUES ($1, $2)`, [`h-${id}`, id]);
    };
    // A removed member's account: verified and once signed in, but its mailbox moved away.
    await stray('removed', 2, true, 'session');
    expect(await deleteAccountWithoutMail(db, 'removed')).toBe(true);
    await stray('keeps-mail', 2, true, 'connection');
    expect(await deleteAccountWithoutMail(db, 'keeps-mail')).toBe(false);
    await stray('in-a-team', 2, true, 'member');
    expect(await deleteAccountWithoutMail(db, 'in-a-team')).toBe(false);
    await pg.close();
  });

  it("holds a removed member's mailbox and gives it over once", async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY);
      CREATE TABLE mail0_user (id text PRIMARY KEY, name text, default_connection_id text);
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text REFERENCES mail0_user(id), name text, picture text, updated_at timestamp);
      CREATE TABLE mail0_handover (connection_id text PRIMARY KEY REFERENCES mail0_connection(id), organization_id text NOT NULL, removed_user_id text REFERENCES mail0_user(id) ON DELETE SET NULL, created_at timestamp NOT NULL DEFAULT now());
      INSERT INTO mail0_user (id, name) VALUES ('gone', 'Gone'), ('again', 'Again'), ('admin', 'Ada Min'), ('next', 'Nex Tee');
      INSERT INTO mail0_connection (id, user_id, name, picture) VALUES ('box', 'gone', 'Gone', 'their-photo'), ('other-box', 'again', 'Again', 'kept');`);
    const db = drizzle(pg) as unknown as DB;
    const owner = async () =>
      (await pg.query<{ user_id: string }>("SELECT user_id FROM mail0_connection WHERE id = 'box'"))
        .rows[0]!.user_id;
    const hold = { ids: ['box'], organizationId: 'biz', adminId: 'admin' };

    await holdMailboxes(db, undefined, { ...hold, removedUserId: 'gone' });
    expect(await owner()).toBe('admin');
    // Under the new holder's own name, without the last one's photo.
    const profile = async (id: string) =>
      (await pg.query(`SELECT name, picture FROM mail0_connection WHERE id = '${id}'`)).rows[0];
    expect(await profile('box')).toEqual({ name: 'Ada Min', picture: null });
    expect(await profile('other-box')).toEqual({ name: 'Again', picture: 'kept' });
    // Removed again later: the handover names the latest removed account.
    await pg.exec("UPDATE mail0_connection SET user_id = 'again'");
    await holdMailboxes(db, undefined, { ...hold, removedUserId: 'again' });
    expect((await pg.query('SELECT removed_user_id FROM mail0_handover')).rows).toEqual([
      { removed_user_id: 'again' },
    ]);

    // A provider whose own step fails: nothing moves, and the mailbox is still held.
    const failing = { transferMailbox: vi.fn().mockRejectedValue(new Error('provider down')) };
    const take = {
      connectionId: 'box',
      organizationId: 'biz',
      fromUserId: 'admin',
      toUserId: 'next',
    };
    await expect(takeOverMailbox(db, failing, take)).rejects.toThrow('provider down');
    expect(await owner()).toBe('admin');

    const provider = { transferMailbox: vi.fn().mockResolvedValue(undefined) };
    expect(await takeOverMailbox(db, provider, { ...take, organizationId: 'other' })).toBe(false);
    // A second claim (PGlite has one connection, so this is sequential, not a true race).
    expect(await takeOverMailbox(db, provider, take)).toBe(true);
    expect(await takeOverMailbox(db, provider, take)).toBe(false);
    expect(await owner()).toBe('next');
    expect(await profile('box')).toEqual({ name: 'Nex Tee', picture: null });
    expect(provider.transferMailbox).toHaveBeenCalledTimes(1);
    expect(
      (await pg.query("SELECT default_connection_id FROM mail0_user WHERE id = 'next'")).rows,
    ).toEqual([{ default_connection_id: 'box' }]);
    await pg.close();
  });

  it('gives every domain a user brings to the one business they run', async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_organization (id text PRIMARY KEY, name text NOT NULL, slug text NOT NULL UNIQUE, logo text, signature text, metadata text, created_at timestamp NOT NULL DEFAULT now(), postal_address text);
      CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL REFERENCES mail0_organization(id), user_id text NOT NULL, role text NOT NULL, created_at timestamp NOT NULL);
      CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL REFERENCES mail0_organization(id) ON DELETE CASCADE, mail_provider text NOT NULL, created_at timestamp NOT NULL DEFAULT now());`);
    const db = drizzle(pg, { schema }) as unknown as DB;
    let n = 0;
    const join = (organizationId: string, userId: string, role: string) =>
      pg.query('INSERT INTO mail0_member VALUES ($1, $2, $3, $4, $5)', [
        `m${++n}`,
        organizationId,
        userId,
        role,
        new Date(Date.UTC(2026, 0, n)).toISOString(),
      ]);
    // Ann's business, as her first Zitadel sign-in made it (lib/zitadel.ts).
    await pg.query(
      "INSERT INTO mail0_organization (id, name, slug) VALUES ('org:acme.test', 'Acme', 'org:acme.test')",
    );
    await join('org:acme.test', 'ann', 'owner');
    const attach = (domain: string, userId: string) =>
      attachDomain(db, { domain, userId, mailProvider: 'cloudflare' });

    await attach('Acme.test', 'ann');
    await attach('acme-two.test', 'ann');
    expect(await businessDomains(db, 'org:acme.test')).toEqual(['acme.test', 'acme-two.test']);
    // An admin's new domain joins the business they administer; a retry changes nothing.
    await join('org:acme.test', 'bo', 'admin');
    await attach('acme-three.test', 'bo');
    await attach('acme-three.test', 'bo');
    expect((await findBusiness(db, 'ACME-THREE.test'))?.business.id).toBe('org:acme.test');
    // A member runs nothing, and businesses come only from Zitadel: their domain is refused.
    await join('org:acme.test', 'cy', 'member');
    await expect(attach('cy.test', 'cy')).rejects.toThrow('runs no business');
    expect(await findBusiness(db, 'cy.test')).toBeUndefined();
    expect(await findBusiness(db, 'nobody.test')).toBeUndefined();
    await pg.close();
  });

  it('shows photos kept here to the people of the business, and to nobody else', async () => {
    const pg = new PGlite();
    await pg.exec(`CREATE TABLE mail0_member (id text PRIMARY KEY, organization_id text NOT NULL, user_id text NOT NULL);
      CREATE TABLE mail0_organization_domain (domain text PRIMARY KEY, organization_id text NOT NULL);
      CREATE TABLE mail0_connection (id text PRIMARY KEY, user_id text NOT NULL, email text NOT NULL, picture text, provider_id text NOT NULL);
      INSERT INTO mail0_member VALUES ('1', 'acme', 'ann'), ('2', 'acme', 'bo'), ('3', 'other', 'cy');
      INSERT INTO mail0_organization_domain VALUES ('acme.test', 'acme'), ('other.test', 'other');
      INSERT INTO mail0_connection VALUES
        ('ann-work', 'ann', 'Ann@Acme.test', 'ann.png', 'cloudflare'),
        ('ann-home', 'ann', 'ann@home.test', 'home.png', 'cloudflare'),
        ('ann-login', 'ann', 'ceo@acme.test', 'login.png', 'imap'),
        ('bo-work', 'bo', 'bo@acme.test', null, 'cloudflare'),
        ('cy-work', 'cy', 'cy@other.test', 'cy.png', 'cloudflare');`);
    const db = drizzle(pg) as unknown as DB;
    const seen = async (viewer: string, box?: string) =>
      (await colleaguePhotos(db, viewer, ['cloudflare'], box)).map((p) => p.picture);
    expect(await seen('bo')).toEqual(['ann.png']);
    expect(await seen('cy')).toEqual(['cy.png']);
    expect(await seen('bo', 'ann-work')).toEqual(['ann.png']);
    expect(await seen('bo', 'ann-home')).toEqual([]);
    // Anyone can type an address of the business for a server of their own.
    expect(await seen('bo', 'ann-login')).toEqual([]);
    expect(await seen('cy', 'ann-work')).toEqual([]);
    expect(await seen('stranger')).toEqual([]);
    await pg.close();
  });

  it("keeps only the business's own mailboxes when a member leaves, never their logins", () => {
    const provider = (id: string) =>
      id === 'cloudflare' || id === 'google'
        ? { capabilities: { heldByBusiness: id === 'cloudflare' } as ProviderCapabilities }
        : undefined;
    const mailboxes = [
      { email: 'Ann@Acme.test', providerId: 'cloudflare' },
      { email: 'ann@acme-two.test', providerId: 'cloudflare' },
      { email: 'ann@acme.test', providerId: 'google' },
      { email: 'ann@acme.test', providerId: 'imap' },
      { email: 'ann@elsewhere.test', providerId: 'cloudflare' },
    ];
    expect(businessMailboxes(mailboxes, ['acme.test', 'acme-two.test'], provider)).toEqual(
      mailboxes.slice(0, 2),
    );
  });
});
