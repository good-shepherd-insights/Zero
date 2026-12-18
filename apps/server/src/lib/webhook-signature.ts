/** How old (or early) a signed request may be, in seconds. */
const MAX_AGE_S = 300;

const hex = (value: string) =>
  new Uint8Array(value.match(/../g)!.map((byte) => parseInt(byte, 16)));

/**
 * Checks a `t=<unix>,v1=<hex>[,v1=…]` webhook signature (connect, AI Inbx): HMAC-SHA256 of
 * `<t>.<raw body>` with the endpoint secret, any `v1` may match (secret rotation), within
 * five minutes.
 */
export const verifyWebhookSignature = async (
  secret: string,
  header: string | null | undefined,
  rawBody: string,
  now = Date.now(),
) => {
  const parts = (header ?? '').split(',').map((part) => part.trim().split('=', 2));
  const timestamp = parts.find(([key]) => key === 't')?.[1] ?? '';
  if (!/^\d+$/.test(timestamp) || Math.abs(now / 1000 - Number(timestamp)) > MAX_AGE_S)
    return false;
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['verify'],
  );
  const signed = encoder.encode(`${timestamp}.${rawBody}`);
  // crypto.subtle.verify compares in constant time.
  for (const [name, value] of parts)
    if (name === 'v1' && value && /^([0-9a-f]{2}){32}$/i.test(value))
      if (await crypto.subtle.verify('HMAC', key, hex(value), signed)) return true;
  return false;
};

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
