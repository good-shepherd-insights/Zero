/**
 * Every mail provider the app runs, side by side. Adding one is a module implementing
 * `MailProvider` (./types.ts), its id in ./ids.ts and one entry in `registered`.
 */
import type { MailProvider } from './types';
import type { MailProviderId } from './ids';
import { cloudflare } from './cloudflare';
import { microsoft } from './microsoft';
import { google } from './google';
import { aiinbx } from './aiinbx';
import { imap } from './imap';

// Keyed by id: a missing, extra or mismatched provider does not compile.
const byIdTable = { google, microsoft, imap, cloudflare, aiinbx } satisfies {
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

/** Undefined for an id no provider registered, e.g. a row left by a removed provider. */
export const findMailProvider = (id: string) => byId.get(id);

export const mailProvider = (id: string): MailProvider => {
  const provider = byId.get(id);
  if (!provider) throw new Error(`Mail provider not supported: ${id}`);
  return provider;
};

export type { MailProvider, ProviderCapabilities, ProviderEnv } from './types';
