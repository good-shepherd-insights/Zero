import type { HonoContext } from '../ctx';
import type { Context } from 'hono';

// The local part stops at URL separators, so an address in a query string takes only itself.
const EMAIL = /[^\s<>"'()@:,/?&=]+(?:@|%40)[a-z0-9-]+(?:\.[^\s<>"'()@,]+)*/gi;
// Sender Rewriting Scheme bounce addresses carry the original address before the `@`, split by `=`.
const SRS = /\bSRS[01][=+-][^\s<>"'()@:,/?&]*(?:@|%40)[a-z0-9-]+(?:\.[^\s<>"'()@,]+)*/gi;
// Auth header values; `token=` (and URL signature) and JSON `"token": "…"` values; and long
// key-like runs (base64 secrets). JWTs and keys with a known prefix are PREFIXED_KEY's.
// UUIDs are ids, not secrets, and stay.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TOKEN = new RegExp(
  [
    '(?:bearer|basic):?\\s+[^\\s"\',]+',
    '(?<=(?:token|key|secret|password|code|sig|signature|credential)=)[^&\\s"\',]+',
    '(?<="(?:\\w*(?:token|key|secret|password))"\\s*:\\s*")[^"]+',
    // With a digit, so long snake_case words stay.
    `\\b(?!${UUID}\\b)(?=[A-Za-z_\\-+/=]*\\d)[A-Za-z0-9_\\-+/=]{32,}`,
  ].join('|'),
  'gi',
);
// Case-sensitive, and with a digit, so words like "re_authenticate_session" stay.
const PREFIXED_KEY =
  /\beyJ[\w-]+\.[\w-]+\.[\w-]*|\b(?:(?:sk|pk|rk|re|ghp|gho|ghs|xox[abp])[_-]|AIza)(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,}/g;

/** Text safe to log or show: addresses and token-like values replaced. */
export const scrub = (text: string) =>
  text
    .replace(SRS, '[email]')
    .replace(EMAIL, '[email]')
    .replace(PREFIXED_KEY, '[token]')
    .replace(TOKEN, '[token]');

/** The id a client can quote to find a request's log line: Cloudflare's ray id. */
export const requestIdOf = (c?: Context<HonoContext>) => c?.req.header('cf-ray');

export interface LogErrorOptions {
  /** The route, procedure or URL the error came from; scrubbed. */
  path?: string;
  /** The client build that reported the error. */
  release?: string;
  /** `warn` for failures the caller recovers from. */
  level?: 'error' | 'warn';
}

/**
 * Logs an error without its data (which can hold tokens or mail), scrubbed, and returns the
 * request id a client can quote (none off Cloudflare).
 */
export const logError = (
  where: string,
  err: unknown,
  c?: Context<HonoContext>,
  { path, release, level = 'error' }: LogErrorOptions = {},
) => {
  const requestId = requestIdOf(c);
  const error = err instanceof Error ? err : new Error(String(err));
  console[level](`Error in ${scrub(where)} handler`, {
    requestId,
    path: path && scrub(path),
    release,
    name: error.name,
    message: scrub(error.message),
    code: (error as { code?: unknown }).code,
    cause: error.cause instanceof Error ? scrub(error.cause.message) : undefined,
    user: c?.var.sessionUser?.id.slice(0, 8),
  });
  return requestId;
};
