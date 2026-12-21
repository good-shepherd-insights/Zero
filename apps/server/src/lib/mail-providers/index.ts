/**
 * Every mail provider the app runs, side by side. Adding one is a module implementing
 * `MailProvider` (./types.ts), its id in ./ids.ts and one entry in `registered`.
 */
import type { MailProvider, ProviderCapabilities } from './types';
import { aiinbxLinked } from './aiinbx-linked';
import type { MailProviderId } from './ids';
import { cloudflare } from './cloudflare';
import type { ZeroEnv } from '../../env';
import { logError } from '../log-error';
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

/**
 * After a mailbox's row is gone, its address stops routing (unregisterAddress). A failure leaves
 * an unused rule, never a mailbox without its route, so it is only logged.
 */
export const unrouteMailbox = (mailbox: { id: string; providerId: string; email: string }) =>
  findMailProvider(mailbox.providerId)
    ?.unregisterAddress?.(mailbox.email)
    .catch((error) =>
      logError('mailbox route removal', error, undefined, { id: mailbox.id, level: 'warn' }),
    );

export const mailProvider = (id: string): MailProvider => {
  const provider = byId.get(id);
  if (!provider) throw new Error(`Mail provider not supported: ${id}`);
  return provider;
};

export type { MailProvider, ProviderCapabilities, ProviderEnv } from './types';
