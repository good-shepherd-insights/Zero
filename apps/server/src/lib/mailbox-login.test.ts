import { beforeEach, describe, expect, it, vi } from 'vitest';
import { memoryAdapter } from 'better-auth/adapters/memory';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';

const { privateKey, publicKey } = await generateKeyPair('RS256');
const signed = (claims: object, issuer: string, audience: string) =>
  new SignJWT({ ...claims })
    .setProtectedHeader({ alg: 'RS256', kid: 'k' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);
const keys = async () => ({
  keys: [{ ...(await exportJWK(publicKey)), kid: 'k', alg: 'RS256' }],
});
const APP = 'https://mail.test';
const API = 'https://api.mail.test';
const ISSUER = 'https://id.test';
const person = {
  sub: 'z1',
  email: 'ann@acme.test',
  email_verified: true,
  name: 'Ann',
  'urn:zitadel:iam:user:resourceowner:id': 'o1',
};

vi.mock('../env', () => ({
  env: {
    VITE_PUBLIC_APP_URL: 'https://mail.test',
    VITE_PUBLIC_BACKEND_URL: 'https://api.mail.test',
    COOKIE_DOMAIN: 'mail.test',
    BETTER_AUTH_SECRET: 'a-secret-for-this-test-only-0123456789',
    HYPERDRIVE: { connectionString: '' },
    GOOGLE_CLIENT_ID: 'google-app',
    GOOGLE_CLIENT_SECRET: 's',
    ZITADEL_ISSUER: 'https://id.test',
    ZITADEL_CLIENT_ID: 'zitadel-app',
    ZITADEL_CLIENT_SECRET: 's',
    ZITADEL_PROJECT_ID: 'p',
    ZITADEL_CLOCK_SKEW_SECONDS: '5',
    ZITADEL_SESSION_SECONDS: '3600',
    ZITADEL_PRIVATE: {
      fetch: async (url: string) =>
        Response.json(
          new URL(url).pathname === '/oauth/v2/keys'
            ? await keys()
            : { id_token: await signed(person, ISSUER, 'zitadel-app'), access_token: 'a' },
        ),
    },
  },
}));
let store: Record<string, Record<string, unknown>[]>;
vi.mock('better-auth/adapters/drizzle', () => ({ drizzleAdapter: () => memoryAdapter(store) }));
vi.mock('../db', () => ({ createDb: () => ({ db: {} }) }));
vi.mock('./zitadel', async (original) => ({
  ...(await original<typeof import('./zitadel')>()),
  signInBusiness: async () => 'o1',
}));
const createConnection = vi.fn(async (..._: unknown[]) => [{ id: 'mailbox' }]);
vi.mock('./server-utils', () => ({
  withDb: (run: (db: unknown) => unknown) => run({}),
  getZeroDB: async (userId: string) => ({
    createConnection: (...of: unknown[]) => createConnection(userId, ...of),
    findUserSettings: async () => ({}),
  }),
  getZeroAgent: async () => ({ retryMailboxSync: async () => {} }),
}));
vi.mock('./teams/leave', () => ({ leaveAndDelete: vi.fn() }));
vi.mock('./oauth-login', () => ({ endLogin: vi.fn() }));
vi.mock('./mail-providers', () => ({
  mailProvider: () => ({
    oauthDriver: () => ({
      getUserInfo: async () => ({ address: mailbox.email, name: '', photo: '' }),
      getScope: () => '',
    }),
  }),
}));
const { createAuth } = await import('./auth');

/** The Google account that signs in at Google. */
let mailbox: { sub: string; email: string };
/** One browser: it keeps its cookies. */
const browser = () => {
  const cookies = new Map<string, string>();
  return async (path: string, body?: object) => {
    const response = await createAuth()
      .handler(
        new Request(path.startsWith('http') ? path : `${API}/api/auth${path}`, {
          method: body ? 'POST' : 'GET',
          headers: {
            origin: APP,
            'content-type': 'application/json',
            cookie: [...cookies].map((pair) => pair.join('=')).join('; '),
          },
          body: body && JSON.stringify(body),
        }),
      )
      .catch(
        (refused: { statusCode: number }) => new Response(null, { status: refused.statusCode }),
      );
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0]!.split(/=(.*)/s);
      cookies.set(name!, value!);
    }
    return response;
  };
};
type Browser = ReturnType<typeof browser>;
/** Starts at `path`, signs in at the provider, and comes back. */
const through = async (go: Browser, path: string, provider: string) => {
  const started = await go(path, { provider, callbackURL: `${APP}/mail` });
  const { url } = ((await started.json().catch(() => null)) ?? {}) as { url?: string };
  if (!url) return started;
  const state = new URL(url).searchParams.get('state')!;
  return go(`/callback/${provider}?code=c&state=${encodeURIComponent(state)}`);
};
const signedIn = async (go: Browser) =>
  ((await (await go('/get-session')).json()) as { user: { id: string } } | null)?.user.id;

beforeEach(() => {
  createConnection.mockClear();
  store = Object.fromEntries(
    [
      'user',
      'session',
      'account',
      'verification',
      'jwks',
      'organization',
      'member',
      'invitation',
    ].map((table) => [table, []]),
  );
  vi.stubGlobal('fetch', async (url: string | URL) =>
    Response.json(
      String(url).endsWith('/certs')
        ? await keys()
        : { access_token: 'a', refresh_token: 'r', id_token: await googleToken() },
    ),
  );
});

const googleToken = () =>
  signed(
    { ...mailbox, email_verified: true, name: 'M' },
    'https://accounts.google.com',
    'google-app',
  );

describe.each(['stranger@gmail.test', person.email])(
  'a mailbox login is no way in for %s',
  (email) => {
    it.each([
      ['through Google', (go: Browser) => through(go, '/sign-in/social', 'google')],
      [
        'with a token from Google',
        async (go: Browser) =>
          go('/sign-in/social', {
            provider: 'google',
            idToken: { token: await googleToken(), accessToken: 'a', refreshToken: 'r' },
          }),
      ],
    ])('%s: nothing is made', async (_, signIn) => {
      const ann = browser();
      await through(ann, '/sign-in/social', 'zitadel');
      const before = structuredClone(store);
      mailbox = { sub: 'g1', email };
      const other = browser();
      expect((await signIn(other)).status).toBe(403);
      expect(await signedIn(other)).toBeUndefined();
      expect(store.user).toEqual(before.user);
      expect(store.account).toEqual(before.account);
      expect(createConnection).not.toHaveBeenCalled();
      expect(await signedIn(ann)).toBe(store.user![0]!.id);
    });
  },
);

it('someone signed in with Zitadel adds a mailbox, and stays signed in', async () => {
  const ann = browser();
  await through(ann, '/sign-in/social', 'zitadel');
  const id = await signedIn(ann);
  expect(id).toBe(store.user![0]!.id);
  mailbox = { sub: 'g1', email: 'ann@gmail.test' };
  const back = await through(ann, '/link-social', 'google');
  expect(back.headers.get('location')).toBe(`${APP}/mail`);
  expect(createConnection.mock.calls.map((call) => call.slice(0, 3))).toEqual([
    [id, 'google', 'ann@gmail.test'],
  ]);
  expect(store.user).toHaveLength(1);
  expect(await signedIn(ann)).toBe(id);
});
