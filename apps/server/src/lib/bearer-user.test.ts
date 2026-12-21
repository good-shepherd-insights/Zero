import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { describe, expect, it } from 'vitest';
import { bearerUserId } from './bearer-user';

const keyPair = async () => {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  return { privateKey, jwks: { keys: [{ ...(await exportJWK(publicKey)), alg: 'ES256' }] } };
};
const sign = (key: CryptoKey, claims: { sub?: string; exp?: number }) => {
  const jwt = new SignJWT({}).setProtectedHeader({ alg: 'ES256' });
  if (claims.sub) jwt.setSubject(claims.sub);
  return jwt.setExpirationTime(claims.exp ?? '1h').sign(key);
};

describe('bearerUserId', () => {
  it('names the user of a token our keys signed', async () => {
    const { privateKey, jwks } = await keyPair();
    expect(await bearerUserId(await sign(privateKey, { sub: 'user-1' }), jwks)).toBe('user-1');
  });

  it('refuses garbage, foreign, expired and subject-less tokens instead of throwing', async () => {
    const ours = await keyPair();
    const theirs = await keyPair();
    const past = Math.floor(Date.now() / 1000) - 60;
    for (const token of [
      'not-a-jwt',
      await sign(theirs.privateKey, { sub: 'user-1' }),
      await sign(ours.privateKey, { sub: 'user-1', exp: past }),
      await sign(ours.privateKey, {}),
    ])
      expect(await bearerUserId(token, ours.jwks)).toBeNull();
  });
});
