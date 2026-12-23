import { refreshAccessToken, type TokenSet } from '../imap/oauth';
import type { ManagerConfig } from '../driver/types';
import { env } from '../../env';

export interface OutlookSettings {
  /**
   * Microsoft replaces a refresh token when it is used: saves the new one, or throws. Returns the
   * one the mailbox now has, which another login of it may have saved first.
   */
  onReplaced(old: string, next: string): Promise<string>;
}

/** Renewed this long before it ends, so no request leaves with a token about to end. */
const EARLY_MS = 60_000;

/**
 * The access token of one mailbox's login, renewed when it runs out; calls that need a new one at
 * the same moment share it. A replaced refresh token is saved before anything uses it: if that
 * fails the call fails, and the next one starts again from the login that is saved.
 */
export const outlookLogin = (
  { auth, settings }: ManagerConfig<OutlookSettings>,
  scopes: string[],
  fetcher?: typeof fetch,
) => {
  let current: TokenSet | undefined;
  let renewing: Promise<TokenSet> | undefined;
  const renew = async () => {
    const old = auth.refreshToken;
    const next = await refreshAccessToken(
      'microsoft',
      { clientId: env.MICROSOFT_CLIENT_ID!, clientSecret: env.MICROSOFT_CLIENT_SECRET! },
      old,
      fetcher,
      scopes,
    );
    if (next.refreshToken && next.refreshToken !== old)
      auth.refreshToken = settings
        ? await settings.onReplaced(old, next.refreshToken)
        : next.refreshToken;
    return (current = next);
  };
  return async () => {
    if (current && current.expiresAt > Date.now() + EARLY_MS) return current.accessToken;
    renewing ??= renew().finally(() => (renewing = undefined));
    return (await renewing).accessToken;
  };
};
