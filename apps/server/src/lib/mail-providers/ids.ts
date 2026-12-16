/**
 * Every mail provider's id. A leaf module with no imports, so any code can type a provider id
 * without importing the providers; ./index.ts fails to compile unless each id has one provider.
 */
export type MailProviderId = 'google' | 'microsoft' | 'imap' | 'cloudflare' | 'aiinbx';
