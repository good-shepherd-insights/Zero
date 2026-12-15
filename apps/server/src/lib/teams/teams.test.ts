import { memoryAdapter } from 'better-auth/adapters/memory';
import { describe, expect, it } from 'vitest';
import { inviteOpen, teamsGuard, teamsPlugin } from '.';
import { betterAuth } from 'better-auth';

const makeAuth = () =>
  betterAuth({
    baseURL: 'http://auth.test',
    secret: 'test-secret-test-secret-test-secret',
    database: memoryAdapter({ user: [], session: [], account: [], verification: [], organization: [], member: [], invitation: [] }),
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
    const cookie = signUp.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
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

    for (const path of ['invite-member', 'remove-member', 'leave', 'update-member-role', 'cancel-invitation', 'set-active']) {
      const direct = await auth.handler(
        new Request(`http://auth.test/api/auth/organization/${path}`, {
          method: 'POST',
          headers: { cookie, 'content-type': 'application/json', origin: 'http://auth.test' },
          body: JSON.stringify({ organizationId: org!.id, email: 'x@gmail.test', role: 'member', memberIdOrEmail: 'x' }),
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
});
