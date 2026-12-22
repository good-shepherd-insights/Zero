/**
 * Every mail provider the app runs, side by side. Adding one is a module implementing
 * `MailProvider` (./types.ts), its id in ./ids.ts and one entry in `registered`.
 */
import type { MailProvider, ProviderCapabilities } from './types';
import { aiinbxLinked } from './aiinbx-linked';
import { withFreshDb } from '../server-utils';
import { connection } from '../../db/schema';
import type { MailProviderId } from './ids';
import { and, eq, sql } from 'drizzle-orm';
import { cloudflare } from './cloudflare';
import type { ZeroEnv } from '../../env';
import { microsoft } from './microsoft';
import { google } from './google';
import { aiinbx } from './aiinbx';
import { imap } from './imap';

// Keyed by id: a missing, extra or mismatched provider does not compile.
const byIdTable = { google, microsoft, imap, cloudflare, aiinbx, aiinbxLinked } satisfies {
  [Id in MailProviderId]: MailProvider & { id: Id };
};
const registered = Object.values(byIdTable);

export const mailProviders: readonly MailProvider[] = registered;

type Registered = (typeof byIdTable)[MailProviderId];

export type { MailProviderId };

/** The providers whose mailboxes a business holds, so their addresses are really its people's. */
export const businessProviders = mailProviders
  .filter(({ capabilities }) => capabilities.heldByBusiness)
  .map(({ id }) => id);

/**
 * The providers whose mailboxes' photos are shown to the business: kept here, on addresses the
 * business holds. A person can type any address for their own login, so its photo proves nothing.
 */
export const photoProviders = mailProviders
  .filter(({ capabilities }) => capabilities.heldByBusiness && !capabilities.keepsProfile)
  .map(({ id }) => id);

/** Every provider's setup API by id, for `connections.<id>` (see trpc/routes/connections.ts). */
export const setupRouters = Object.fromEntries(
  registered.flatMap((provider) => ('setup' in provider ? [[provider.id, provider.setup]] : [])),
) as {
  [P in Registered as P extends { setup: unknown } ? P['id'] : never]: P extends { setup: infer R }
    ? R
    : never;
};

const byId = new Map<string, MailProvider>(
  mailProviders.map((provider) => [provider.id, provider]),
);

/** Whether this deployment offers new `provider` mailboxes: it has a way to connect and is set up. */
export const isOffered = (provider: MailProvider, env: ZeroEnv) =>
  provider.capabilities.connect !== 'none' && (provider.available?.(env) ?? true);

/** The connect kinds and signup forms the signup step has a mailbox form for. */
const SIGNUP_STEPS = [
  'hosted',
  'server-settings',
] as const satisfies ProviderCapabilities['connect'][];
type SignupStep = (typeof SIGNUP_STEPS)[number];
const isSignupStep = (kind: string): kind is SignupStep =>
  (SIGNUP_STEPS as readonly string[]).includes(kind);

/**
 * The form the signup step makes `provider`'s mailboxes on: the connect screen's where signup has
 * it and the deployment offers it, else bringing a domain through connect (`domainConnect`) if
 * the provider is set up for it, else null.
 */
export const signupStep = (
  provider: MailProvider,
  env: ZeroEnv,
): SignupStep | 'domain-connect' | null => {
  const { connect } = provider.capabilities;
  if (isOffered(provider, env) && isSignupStep(connect)) return connect;
  return provider.domainConnect && (provider.available?.(env) ?? true) ? 'domain-connect' : null;
};

/** Undefined for an id no provider registered, e.g. a row left by a removed provider. */
export const findMailProvider = (id: string) => byId.get(id);

/** A removed mailbox's address, and what its provider kept to stop routing it (addressRoute). */
export type RoutedMailbox = { providerId: string; email: string; route?: unknown };

/**
 * After a mailbox's row is gone, its address stops routing (unregisterAddress), unless a mailbox
 * opened on it since: that one needs the route.
 */
export const unrouteMailbox = async ({ providerId, email, route }: RoutedMailbox) => {
  const provider = findMailProvider(providerId);
  if (!provider?.unregisterAddress) return;
  const reopened = await withFreshDb((db) =>
    db.query.connection.findFirst({
      columns: { id: true },
      where: and(
        eq(connection.providerId, providerId),
        eq(sql`lower(${connection.email})`, email.toLowerCase()),
      ),
    }),
  );
  if (!reopened) await provider.unregisterAddress(email, route);
};

export const mailProvider = (id: string): MailProvider => {
  const provider = byId.get(id);
  if (!provider) throw new Error(`Mail provider not supported: ${id}`);
  return provider;
};

export type { MailProvider, ProviderCapabilities, ProviderEnv } from './types';
