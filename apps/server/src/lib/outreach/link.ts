import { CredentialCipher, CredentialKeyError } from '../crypto/credentials';
import { fromBase64Url, toBase64Url } from '../base64url';
import { env } from '../../env';

/** Who an unsubscribe link is for: one address, and the business it stops hearing from. */
export type Unsubscriber = { organizationId: string; address: string };

/** Kept apart from the stored logins the same keys encrypt: neither opens as the other. */
const AAD = 'unsubscribe-link';
const cipher = () => new CredentialCipher(env.CREDENTIALS_ENCRYPTION_KEYS);

/**
 * The link's last part. Encrypted, so nobody can read the address in it or make one for another.
 * The same each time, so an email sent again after a lost answer is the same email.
 */
export const sealUnsubscriber = async ({ organizationId, address }: Unsubscriber) => {
  const sealed = await cipher().encryptRepeatably(JSON.stringify([organizationId, address]), AAD);
  return toBase64Url(`${sealed.keyVersion}:${sealed.iv}:${sealed.ciphertext}`);
};

/** One person's links: the page to open, and the address a mail app's own button posts to. */
export const unsubscribeLinks = async (unsubscriber: Unsubscriber) => {
  const token = await sealUnsubscriber(unsubscriber);
  return {
    page: `${env.VITE_PUBLIC_APP_URL}/unsubscribe/${token}`,
    oneClick: `${env.VITE_PUBLIC_BACKEND_URL}/api/public/unsubscribe/${token}`,
  };
};

/** Null for a link that was changed, cut short, or made with a key no longer in the setting. */
export const openUnsubscriber = async (token: string): Promise<Unsubscriber | null> => {
  const keys = cipher();
  // Our mistake, not the link's: it must not read as a broken link.
  if (!keys.configured) throw new CredentialKeyError('CREDENTIALS_ENCRYPTION_KEYS is not set');
  try {
    const [keyVersion, iv = '', ciphertext = ''] = fromBase64Url(token).split(':');
    const text = await keys.decrypt({ keyVersion: Number(keyVersion), iv, ciphertext }, AAD);
    const [organizationId, address] = JSON.parse(text) as [string, string];
    return { organizationId, address };
  } catch {
    return null;
  }
};
