import { memoryAdapter } from 'better-auth/adapters/memory';
import { describe, expect, it } from 'vitest';
import { teamsGuard, teamsPlugin } from '.';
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
    // Same browser, an allowed endpoint: the 403 above is the guard, not the request.
    const list = await auth.handler(
      new Request('http://auth.test/api/auth/organization/list', { headers: { cookie } }),
    );
    expect(list.status).toBe(200);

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

    const accept = await auth.handler(
      new Request('http://auth.test/api/auth/organization/accept-invitation', {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', origin: 'http://auth.test' },
        body: JSON.stringify({ invitationId: invite.id }),
      }),
    );
    expect(accept.status).toBe(403);
  });
});
