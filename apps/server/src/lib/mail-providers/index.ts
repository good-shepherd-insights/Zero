/**
 * Every mail provider the app runs, side by side. Adding one is a module implementing
 * `MailProvider` (./types.ts) and one entry in `registered`; no other code names providers.
 */
import type { MailProvider } from './types';
import { cloudflare } from './cloudflare';
import { microsoft } from './microsoft';
import { google } from './google';
import { imap } from './imap';
import { aiinbx } from './aiinbx';

const registered = [google, microsoft, imap, cloudflare, aiinbx] as const;

export const mailProviders: readonly MailProvider[] = registered;

type Registered = (typeof registered)[number];

/** Every registered provider's id: a table keyed by it must name each provider. */
export type MailProviderId = Registered['id'];

/** Every provider's setup API by id, for `connections.<id>` (see trpc/routes/connections.ts). */
export const setupRouters = Object.fromEntries(
  registered.flatMap((provider) => ('setup' in provider ? [[provider.id, provider.setup]] : [])),
) as {
  [P in Registered as P extends { setup: unknown } ? P['id'] : never]: P extends { setup: infer R }
    ? R
    : never;
};

const byId = new Map(mailProviders.map((provider) => [provider.id, provider]));

/** Undefined for an id no provider registered, e.g. a row left by a removed provider. */
export const findMailProvider = (id: string) => byId.get(id);

export const mailProvider = (id: string): MailProvider => {
  const provider = byId.get(id);
  if (!provider) throw new Error(`Mail provider not supported: ${id}`);
  return provider;
};

export type { MailProvider, ProviderCapabilities, ProviderEnv } from './types';
