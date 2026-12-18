import { sameSecret, verifyWebhookSignature } from './webhook-signature';
import { describe, expect, it } from 'vitest';

describe('verifyWebhookSignature', () => {
  const sign = async (secret: string, t: number, body: string) => {
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${t}.${body}`));
    return Buffer.from(mac).toString('hex');
  };
  const now = 1_765_700_000_000;
  const t = now / 1000;
  const body = '{"type":"email.received"}';

  it('accepts a current signature, including one of several during rotation', async () => {
    const good = await sign('whsec_new', t, body);
    const old = await sign('whsec_old', t, body);
    expect(await verifyWebhookSignature('whsec_new', `t=${t},v1=${good}`, body, now)).toBe(true);
    expect(
      await verifyWebhookSignature('whsec_old', `t=${t},v1=${good},v1=${old}`, body, now),
    ).toBe(true);
  });

  it('rejects a changed body, a wrong secret, a stale timestamp and a malformed header', async () => {
    const good = await sign('whsec_new', t, body);
    expect(await verifyWebhookSignature('whsec_new', `t=${t},v1=${good}`, `${body} `, now)).toBe(
      false,
    );
    expect(await verifyWebhookSignature('whsec_other', `t=${t},v1=${good}`, body, now)).toBe(false);
    expect(
      await verifyWebhookSignature('whsec_new', `t=${t},v1=${good}`, body, now + 301_000),
    ).toBe(false);
    expect(await verifyWebhookSignature('whsec_new', `v1=${good}`, body, now)).toBe(false);
    expect(await verifyWebhookSignature('whsec_new', undefined, body, now)).toBe(false);
  });
});

describe('sameSecret', () => {
  it('matches only the configured secret, and nothing when none is set', async () => {
    expect(await sameSecret('s3cret', 's3cret')).toBe(true);
    expect(await sameSecret('s3cret', 's3cre')).toBe(false);
    expect(await sameSecret('s3cret', undefined)).toBe(false);
    expect(await sameSecret(undefined, undefined)).toBe(false);
    expect(await sameSecret('', '')).toBe(false);
  });
});
