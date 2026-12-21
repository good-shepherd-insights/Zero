import { createLocalJWKSet, errors, jwtVerify, type JSONWebKeySet } from 'jose';

/** The user a bearer token from our own auth server names; null for a bad, expired or foreign token. */
export const bearerUserId = async (token: string, jwks: JSONWebKeySet) => {
  try {
    const { payload } = await jwtVerify(token, createLocalJWKSet(jwks));
    return payload.sub ?? null;
  } catch (error) {
    if (error instanceof errors.JOSEError) return null;
    throw error;
  }
};
