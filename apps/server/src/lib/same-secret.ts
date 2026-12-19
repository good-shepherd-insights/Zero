/**
 * Whether a shared-secret header matches the configured secret, in constant time (HMAC of
 * both, compared by crypto.subtle.verify). An unset secret matches nothing.
 */
export const sameSecret = async (expected: string | undefined, given: string | undefined) => {
  if (!expected || !given) return false;
  const encoder = new TextEncoder();
  const mac = (secret: string, usage: 'sign' | 'verify') =>
    crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      [usage],
    );
  const data = encoder.encode('shared-secret');
  const expectedMac = await crypto.subtle.sign('HMAC', await mac(expected, 'sign'), data);
  return crypto.subtle.verify('HMAC', await mac(given, 'verify'), expectedMac, data);
};
