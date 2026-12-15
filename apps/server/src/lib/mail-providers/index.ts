/**
 * Every mail provider the app runs, side by side. Adding one is a module implementing
 * `MailProvider` (./types.ts) and one line in this list; no other code names providers.
 */
import type { MailProvider } from './types';
import { cloudflare } from './cloudflare';
import { microsoft } from './microsoft';
import { google } from './google';
import { imap } from './imap';
import { aiinbx } from './aiinbx';

export const mailProviders: readonly MailProvider[] = [google, microsoft, imap, cloudflare, aiinbx];

const byId = new Map(mailProviders.map((provider) => [provider.id, provider]));

/** Undefined for an id no provider registered, e.g. a row left by a removed provider. */
export const findMailProvider = (id: string) => byId.get(id);

export const mailProvider = (id: string): MailProvider => {
  const provider = byId.get(id);
  if (!provider) throw new Error(`Mail provider not supported: ${id}`);
  return provider;
};

export type { MailProvider, ProviderCapabilities } from './types';
