import { account, member, organization, zitadelOrganization } from '../db/schema';
import { authorizationCodeRequest, getOAuth2Tokens } from 'better-auth/oauth2';
import { createRemoteJWKSet, customFetch, decodeJwt, jwtVerify } from 'jose';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import type { BetterAuthPlugin } from 'better-auth';
import { genericOAuth } from 'better-auth/plugins';
import { uncached, type DB } from '../db';
import { lockBusinesses } from './teams';
import { and, eq } from 'drizzle-orm';
import { env } from '../env';
import { z } from 'zod';

/** Better Auth's provider id for Zitadel; its callback is /api/auth/callback/zitadel. */
export const ZITADEL = 'zitadel';
const ORG_ID = 'urn:zitadel:iam:user:resourceowner:id';
const ORG_NAME = 'urn:zitadel:iam:user:resourceowner:name';
const ROLES = 'urn:zitadel:iam:org:project:roles';
// Added to every ID token by the login fork (zitadel-login apps/login/src/app/claims/route.ts).
const BUSINESS_NAME = 'business_name';
// 0mail's organization roles, strongest first; the Zitadel project grants the same keys.
const ROLES_BY_RANK = ['owner', 'admin', 'member'] as const;
const strongest = (has: (role: string) => boolean) => ROLES_BY_RANK.find(has) ?? null;

export type ZitadelEnv = {
  ZITADEL_ISSUER?: string;
  ZITADEL_CLIENT_ID?: string;
  ZITADEL_CLIENT_SECRET?: string;
  ZITADEL_PROJECT_ID?: string;
  ZITADEL_CLOCK_SKEW_SECONDS?: string;
  ZITADEL_SESSION_SECONDS?: string;
  /** The 0mail invites service user's token (addPerson). */
  ZITADEL_SERVICE_TOKEN: string;
  /** Workers VPC service to the private Zitadel (wrangler.jsonc vpc_services). */
  ZITADEL_PRIVATE: Pick<Fetcher, 'fetch'>;
};

const seconds = z.coerce.number().int().min(0);
/** Zitadel config from env; a missing or bad value fails startup. */
export const zitadelConfig = (env: ZitadelEnv) => {
  const issuer = z.string().url().parse(env.ZITADEL_ISSUER).replace(/\/$/, '');
  const { host, protocol } = new URL(issuer);
  return {
    issuer,
    clientId: z.string().min(1).parse(env.ZITADEL_CLIENT_ID),
    clientSecret: z.string().min(1).parse(env.ZITADEL_CLIENT_SECRET),
    projectId: z.string().min(1).parse(env.ZITADEL_PROJECT_ID),
    skew: seconds.parse(env.ZITADEL_CLOCK_SKEW_SECONDS),
    sessionSeconds: seconds.positive().parse(env.ZITADEL_SESSION_SECONDS),
    /**
     * Zitadel is not public: server calls go through the VPC service, which speaks plain HTTP. The
     * URL's host and these headers tell Zitadel which instance, and that the issuer is https.
     */
    serverFetch: (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set('x-forwarded-host', host);
      headers.set('x-forwarded-proto', protocol.slice(0, -1));
      return env.ZITADEL_PRIVATE.fetch(`http://${host}${path}`, { ...init, headers });
    },
  };
};
type Config = ReturnType<typeof zitadelConfig>;

const claims = z.object({
  sub: z.string().min(1),
  email: z.string().min(1),
  // Zitadel verifies the address; an unverified one is refused.
  email_verified: z.literal(true),
  name: z.string().optional(),
  [ORG_ID]: z.string().min(1),
  [ORG_NAME]: z.string().optional(),
  [BUSINESS_NAME]: z.string().optional(),
  // { role: { orgId: orgDomain } }
  [ROLES]: z.record(z.string(), z.record(z.string(), z.string())).default({}),
});

/** The person, their business, and their strongest 0mail role granted in that business (or null). */
export function readPerson(raw: unknown) {
  const parsed = claims.safeParse(raw);
  if (!parsed.success) return null;
  const { sub, email, name, [ORG_ID]: orgId, [ROLES]: granted } = parsed.data;
  const role = strongest((key) => granted[key]?.[orgId] !== undefined);
  return {
    sub,
    email,
    name,
    orgId,
    orgName: parsed.data[BUSINESS_NAME] ?? parsed.data[ORG_NAME],
    role,
  };
}

/** Sign in with Zitadel: code flow with PKCE; the code swap and keys go over the private service. */
export function zitadelSignIn(config: Config) {
  const { issuer, clientId, clientSecret, serverFetch } = config;
  const keys = createRemoteJWKSet(new URL(`${issuer}/oauth/v2/keys`), {
    [customFetch]: (url, options) => serverFetch(new URL(url).pathname, options),
  });
  return genericOAuth({
    config: [
      {
        providerId: ZITADEL,
        clientId,
        clientSecret,
        authorizationUrl: `${issuer}/oauth/v2/authorize`,
        scopes: ['openid', 'profile', 'email', 'urn:zitadel:iam:user:resourceowner'],
        pkce: true,
        getToken: async ({ code, redirectURI, codeVerifier }) => {
          // client_secret_basic: Zitadel's recommended method for web apps.
          const { body, headers } = await authorizationCodeRequest({
            code,
            codeVerifier,
            redirectURI,
            options: { clientId, clientSecret },
            authentication: 'basic',
          });
          const response = await serverFetch('/oauth/v2/token', { method: 'POST', body, headers });
          if (!response.ok) throw new Error(`Zitadel token endpoint returned ${response.status}`);
          const { idToken } = getOAuth2Tokens(
            z.record(z.string(), z.unknown()).parse(await response.json()),
          );
          if (!idToken) throw new Error('Zitadel returned no ID token');
          const { payload } = await jwtVerify(idToken, keys, {
            issuer,
            audience: clientId,
            algorithms: ['RS256'],
            requiredClaims: ['sub', 'exp', 'iat'],
            clockTolerance: config.skew,
          });
          // Only the verified ID token is kept: the session hook reads the business from it.
          return { idToken, raw: payload };
        },
        getUserInfo: async ({ raw }) => {
          const person = readPerson(raw);
          return (
            person && {
              id: person.sub,
              email: person.email,
              emailVerified: true,
              name: person.name || person.email,
            }
          );
        },
      },
    ],
  });
}

/**
 * Google and Microsoft only add mailboxes to someone signed in (/link-social). The session hook
 * would refuse their sign-in too, but only after a user or a link to an existing one was saved.
 */
export const zitadelOnly = {
  id: 'zitadel-only',
  hooks: {
    before: [
      {
        matcher: (ctx) => ctx.path === '/sign-in/social' && ctx.body?.provider !== ZITADEL,
        handler: createAuthMiddleware(async () => {
          throw new APIError('FORBIDDEN');
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

const callback = z.object({
  path: z.literal('/callback/:id'),
  params: z.object({ id: z.literal(ZITADEL) }),
});
/** Whether a database hook runs inside the Zitadel sign-in callback. */
export const isZitadelCallback = (ctx: unknown) => callback.safeParse(ctx).success;

/** The person's Zitadel identity, from the ID token zitadelSignIn verified and kept at their last sign-in. */
export async function personOf(db: DB, userId: string) {
  const rows = await db
    .select({ idToken: account.idToken })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, ZITADEL), uncached))
    .limit(2);
  // Linking a second Zitadel login is off, so two rows mean something is wrong: no identity.
  const idToken = rows.length === 1 ? rows[0]?.idToken : null;
  const person = idToken ? readPerson(decodeJwt(idToken)) : null;
  return idToken && person ? { idToken, ...person } : null;
}
export type Person = NonNullable<Awaited<ReturnType<typeof personOf>>>;

/** The person with the business they sign in to; null for someone who has none. */
export const companyOf = async (db: DB, userId: string) => {
  const person = await personOf(db, userId);
  const business =
    person &&
    (await db.query.zitadelOrganization.findFirst({
      where: eq(zitadelOrganization.zitadelOrgId, person.orgId),
    }));
  return business ? { ...person, organizationId: business.organizationId } : null;
};

// Better Auth sends a refusal to /login?error=<code> only when it has a code.
const refuse = (code: string, message: string) => new APIError('FORBIDDEN', { code, message });

/**
 * Runs as the Zitadel callback makes a session: finds (or, for its owner, creates) the business
 * of the person's Zitadel organization, makes their membership match their Zitadel role, and
 * returns it as the active business. `linkBilling` gets their verified ID token first, so the
 * company is billing's customer before anything is used.
 */
export async function signInBusiness(
  db: DB,
  userId: string,
  productName: string,
  linkBilling?: (idToken: string) => Promise<unknown>,
) {
  const person = await personOf(db, userId);
  if (!person) throw refuse('zitadel_identity_invalid', 'Sign in again.');
  const noRole = () =>
    refuse('zitadel_no_role', `Your business hasn't given you ${productName} access.`);
  if (!person.role) throw noRole();
  const mapped = async () =>
    (
      await db.query.zitadelOrganization.findFirst({
        where: and(eq(zitadelOrganization.zitadelOrgId, person.orgId), uncached),
      })
    )?.organizationId;
  await linkBilling?.(person.idToken).catch((error: unknown) => {
    console.error('[zitadel] billing link failed', error);
    throw refuse('billing_unavailable', 'Billing is unavailable. Try again shortly.');
  });
  let organizationId = await mapped();
  const isNew = !organizationId;
  if (!organizationId) {
    if (person.role !== 'owner')
      throw refuse('zitadel_owner_first', "Ask your business's owner to sign in first.");
    // The business and its mapping land together; the slug means nothing here, the mapping is the join key.
    const id = crypto.randomUUID();
    await db
      .transaction(async (tx) => {
        await tx
          .insert(organization)
          .values({ id, name: person.orgName || productName, slug: id, createdAt: new Date() });
        await tx
          .insert(zitadelOrganization)
          .values({ zitadelOrgId: person.orgId, organizationId: id });
      })
      .catch(async (error: unknown) => {
        // Another owner of this business signing in at the same instant made it first.
        if (!(await mapped())) throw error;
      });
    organizationId = await mapped();
    if (!organizationId) throw new Error(`No business for Zitadel organization ${person.orgId}`);
  }
  const id = organizationId;
  // Membership follows the Zitadel role at every sign-in: the one held now, not the token's, or a
  // removal or demotion since the token would be undone. Under the lock those take, so one waits.
  await db.transaction(async (tx) => {
    await lockBusinesses(tx, [id]);
    // No one has been in a new business to be removed from it.
    const held = isNew
      ? undefined
      : await rolesOf(zitadelConfig(env), env.ZITADEL_SERVICE_TOKEN, {
          logins: [person.sub],
          orgId: person.orgId,
        }).catch((error: unknown) => {
          // E.g. an expired service token. Refused, as the token's role may be gone since.
          console.error('[zitadel] sign-in refused: the current role could not be read', error);
          throw refuse('role_check_unavailable', 'Sign-in is unavailable. Try again shortly.');
        });
    // Where Zitadel hides its roles from us, setRole fails too, so no one is removed there.
    if (!isNew && !held)
      console.warn('[zitadel] role taken from the token: organization not managed');
    const role = held ? strongest((key) => held.some((h) => h.keys.includes(key))) : person.role;
    if (!role) throw noRole();
    await tx
      .insert(member)
      .values({ id: crypto.randomUUID(), organizationId: id, userId, role, createdAt: new Date() })
      .onConflictDoUpdate({ target: [member.organizationId, member.userId], set: { role } });
  });
  return id;
}

/** Where sign-out ends the Zitadel session too, or the next sign-in would silently reuse it. */
export const endSessionUrl = (config: Config, returnTo: string) =>
  `${config.issuer}/oidc/v1/end_session?${new URLSearchParams({ client_id: config.clientId, post_logout_redirect_uri: returnTo })}`;

/** The Zitadel organization a business signs in from, or null for one that has none. */
export const findZitadelOrg = async (db: Pick<DB, 'select'>, organizationId: string) => {
  const [row] = await db
    .select({ zitadelOrgId: zitadelOrganization.zitadelOrgId })
    .from(zitadelOrganization)
    .where(eq(zitadelOrganization.organizationId, organizationId))
    .limit(1);
  return row?.zitadelOrgId ?? null;
};

/** The Zitadel organization a business signs in from (written at its owner's first sign-in). */
export const zitadelOrgOf = async (db: Pick<DB, 'select'>, organizationId: string) => {
  const org = await findZitadelOrg(db, organizationId);
  if (!org) throw new Error(`Business ${organizationId} has no Zitadel organization`);
  return org;
};

/** Zitadel refused what the person typed (e.g. a password its policy rejects); `message` is Zitadel's. */
export class ZitadelRejected extends Error {}

/** Longest a call to Zitadel may take. */
const TIMEOUT_MS = 10_000;

/**
 * Calls Zitadel's API as the 0mail invites service user, whose token `serviceToken` is:
 * ORG_USER_MANAGER in each org that holds 0mail only (the login fork's products.json "manager").
 * Undefined when what it makes is already there (409).
 */
const serviceCall =
  (config: Config, serviceToken: string) =>
  async (path: string, body: unknown): Promise<unknown> => {
    const response = await config.serverFetch(path, {
      method: 'POST',
      headers: { authorization: `Bearer ${serviceToken}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (response.ok) return response.json();
    if (response.status === 409) return;
    const { code, message } = z
      .object({ code: z.string().default(''), message: z.string().default('') })
      .catch({ code: '', message: '' })
      .parse(await response.json().catch(() => ({})));
    // Only this 400 is about what was typed; failed_precondition, for one, is about Zitadel's state.
    if (code === 'invalid_argument') throw new ZitadelRejected(message);
    throw new Error(`Zitadel ${path} returned ${response.status}: ${message}`);
  };

const AUTHORIZATIONS = '/zitadel.authorization.v2.AuthorizationService';
const USERS = '/zitadel.user.v2.UserService';

/**
 * The 0mail roles these logins hold in a Zitadel organization, by grant. Undefined where the service
 * user isn't a manager: Zitadel answers it with an empty list there, not a refusal.
 */
async function rolesOf(
  config: Config,
  serviceToken: string,
  { logins, orgId }: { logins: string[]; orgId: string },
) {
  const call = serviceCall(config, serviceToken);
  // Needs user.grant.read.
  const { authorizations } = z
    .object({
      authorizations: z
        .array(
          z.object({
            id: z.string().min(1),
            roles: z.array(z.object({ key: z.string() })).default([]),
          }),
        )
        .default([]),
    })
    .parse(
      await call(`${AUTHORIZATIONS}/ListAuthorizations`, {
        filters: [
          { inUserIds: { ids: logins } },
          { organizationId: { id: orgId } },
          { projectId: { id: config.projectId } },
        ],
      }),
    );
  if (authorizations.length)
    return authorizations.map(({ id, roles }) => ({ id, keys: roles.map((role) => role.key) }));
  // Every organization has someone in it, so seeing no one means not being allowed to look.
  const { result } = z.object({ result: z.array(z.unknown()).default([]) }).parse(
    await call(`${USERS}/ListUsers`, {
      query: { limit: 1 },
      queries: [{ organizationIdQuery: { organizationId: orgId } }],
    }),
  );
  return result.length ? [] : undefined;
}

/** As `rolesOf`, but throws where it can't tell: a change made there would look done. */
async function visibleRoles(...[config, serviceToken, who]: Parameters<typeof rolesOf>) {
  const held = await rolesOf(config, serviceToken, who);
  if (!held) throw new Error(`The Zitadel service user does not manage organization ${who.orgId}`);
  if (!held.length) console.warn('[zitadel] no role held', { orgId: who.orgId });
  return held;
}

/**
 * `userId`'s logins and the Zitadel organization of a business. Undefined without either: no one
 * comes back to the business by a Zitadel role.
 */
const loginsIn = async (
  db: Pick<DB, 'select'>,
  { userId, organizationId }: { userId: string; organizationId: string },
) => {
  const rows = await db
    .select({ id: account.accountId })
    .from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, ZITADEL)));
  const orgId = await findZitadelOrg(db, organizationId);
  return rows.length && orgId ? { logins: rows.map((row) => row.id), orgId } : undefined;
};

/** Throws where `setRole` would for want of access, before anything that comes ahead of it. */
export async function assertRoleVisible(
  db: Pick<DB, 'select'>,
  config: Config,
  serviceToken: string,
  person: { userId: string; organizationId: string },
) {
  const who = await loginsIn(db, person);
  if (who) await visibleRoles(config, serviceToken, who);
}

/** Makes these grants of `rolesOf`, all of one person, the 0mail role `role`, or takes them (null). */
async function changeRole(
  config: Config,
  serviceToken: string,
  held: { id: string }[],
  role: string | null,
) {
  const call = serviceCall(config, serviceToken);
  // The update needs user.grant.write and the delete user.grant.delete.
  for (const { id } of held)
    if (role) await call(`${AUTHORIZATIONS}/UpdateAuthorization`, { id, roleKeys: [role] });
    else await call(`${AUTHORIZATIONS}/DeleteAuthorization`, { id });
}

/**
 * Makes the 0mail role `userId` has in a business's Zitadel organization `role`, or takes it away
 * (null): every sign-in copies it to their membership, so a change made only here would come back.
 * Their login and their roles in other products stay. Safe to retry. Throws where the service user
 * can't see the business.
 */
export async function setRole(
  db: Pick<DB, 'select'>,
  config: Config,
  serviceToken: string,
  { role, ...person }: { userId: string; organizationId: string; role: string | null },
) {
  const who = await loginsIn(db, person);
  if (!who) return;
  const held = await visibleRoles(config, serviceToken, who);
  await changeRole(config, serviceToken, held, role);
}

/** The invited address already signs in as someone the invite wasn't sent to. */
export class LoginTaken extends Error {}

/** The invitee has no login yet, and no password came to make one with. */
export class PasswordRequired extends Error {}

/**
 * Invites: the id of the invitee's Zitadel login in their business's org, if they have one (a
 * retried accept, or someone removed and invited back). It is theirs only when both its username and
 * its verified email are the invite's and it isn't deactivated.
 */
export async function findLogin(
  config: Config,
  serviceToken: string,
  person: { orgId: string; username: string; email: string },
) {
  const call = serviceCall(config, serviceToken);
  // Connect paths, as the login fork calls them. user/v2 ListUsers (user.read).
  const method = 'TEXT_QUERY_METHOD_EQUALS';
  const { result } = z
    .object({
      result: z
        .array(
          z.object({
            userId: z.string().min(1),
            username: z.string(),
            state: z.string(),
            human: z
              .object({
                email: z.object({ email: z.string(), isVerified: z.boolean().default(false) }),
              })
              .optional(),
          }),
        )
        .default([]),
    })
    .parse(
      await call(`${USERS}/ListUsers`, {
        queries: [
          { organizationIdQuery: { organizationId: person.orgId } },
          { userNameQuery: { userName: person.username, method } },
          { emailQuery: { emailAddress: person.email, method } },
        ],
      }),
    );
  const theirs = result.find(
    ({ username, state, human }) =>
      state === 'USER_STATE_ACTIVE' &&
      username === person.username &&
      human?.email.email === person.email &&
      human.email.isVerified,
  );
  return theirs?.userId;
}

/** Invites: makes the invitee's Zitadel login with `password`, once findLogin found none. */
export async function makeLogin(
  config: Config,
  serviceToken: string,
  person: {
    id: string;
    orgId: string;
    username: string;
    email: string;
    name: string;
    password?: string;
  },
) {
  if (!person.password) throw new PasswordRequired();
  const call = serviceCall(config, serviceToken);
  // Zitadel needs both names; the invite asks for one.
  const [givenName = person.name, ...rest] = person.name.split(' ');
  // user/v2 CreateUser (user.write).
  const made = await call(`${USERS}/CreateUser`, {
    organizationId: person.orgId,
    userId: person.id,
    username: person.username,
    human: {
      profile: { givenName, familyName: rest.join(' ') || givenName },
      email: { email: person.email, isVerified: true },
      password: { password: person.password, changeRequired: false },
    },
  });
  if (!made) throw new LoginTaken();
  return person.id;
}

/** Invites: gives a login its 0mail role in a Zitadel organization, in place of any but owner. */
export async function grantRole(
  config: Config,
  serviceToken: string,
  { login, orgId, role }: { login: string; orgId: string; role: string },
) {
  // authorization/v2 CreateAuthorization (user.grant.write).
  const made = await serviceCall(config, serviceToken)(`${AUTHORIZATIONS}/CreateAuthorization`, {
    userId: login,
    projectId: config.projectId,
    organizationId: orgId,
    roleKeys: [role],
  });
  if (made) return;
  const held = await visibleRoles(config, serviceToken, { logins: [login], orgId });
  // No invite makes an owner less than one: the business could be left without any.
  if (held.some(({ keys }) => keys.includes('owner'))) return;
  await changeRole(config, serviceToken, held, role);
}
