import type { HonoContext } from '../ctx';
import type { Context } from 'hono';

// Every pattern runs in linear time: each starts only where its run of characters starts (a
// lookbehind), lookbehinds are bounded, and no quantified group can match the same text two ways.
// An address-like run: local part, `@` (or `%40`, `%2540`), domain labels (IDN letters too).
const LOCAL = `[^\\s<>"'()@:,/]`;
const AT = '(?:@|%(?:25)?40)';
const DOMAIN = '[\\p{L}0-9-](?:[\\p{L}0-9.-]*[\\p{L}0-9-])?';
// A query value holding an address is replaced whole, so `to=` stays readable.
const QUERY_EMAIL = new RegExp(`(?<=[?&#][\\w.-]{1,64}=)[^&#\\s]*${AT}[^&#\\s]*`, 'giu');
// Sender Rewriting Scheme bounce addresses carry the original address before the `@`.
const SRS = new RegExp(`(?<!${LOCAL})SRS[01][=+-]${LOCAL}*${AT}${DOMAIN}`, 'giu');
const EMAIL = new RegExp(`(?<!${LOCAL})${LOCAL}+${AT}${DOMAIN}`, 'giu');
// Case-sensitive, and with a digit, so words like "re_authenticate_session" stay.
const PREFIXED_KEY =
  /(?<![\w-])(?:eyJ[\w-]+\.[\w-]+(?:\.[\w-]*)?|(?:(?:sk|pk|rk|re|ghp|gho|ghs|xox[abp])[_-]|AIza)(?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{16,})/g;
// UUIDs are ids, not secrets, and stay.
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const SECRET_NAME = 'token|key|secret|password|pw|otp|auth|sig|signature|credential';
// Applied in order, one at a time.
const TOKENS = [
  // `Authorization: <scheme> <value>`, any scheme.
  /(?<=authorization["']?\s{0,2}[:=]\s{0,2}["']?)[^\s"',]+(?:\s+[^\s"',]+)?/gi,
  /\b(?:bearer|basic):?\s+[^\s"',]+/gi,
  // JSON `"…token": "…"` values, escaped quotes included.
  new RegExp(`(?<="\\w{0,32}(?:${SECRET_NAME}|code)"\\s{0,2}:\\s{0,2}")(?:[^"\\\\]|\\\\.)+`, 'gi'),
  // `token=…`, `token: …`, `x-api-key: …`, `'token': '…'`; `code` only with `=`, so status
  // codes stay.
  new RegExp(`(?<=(?:${SECRET_NAME})["']?\\s{0,2}[:=]\\s{0,2}["']?|code=)[^&\\s"',]+`, 'gi'),
  // Long key-like runs (base64 secrets), with a digit so long snake_case words stay.
  new RegExp(
    `(?<![A-Za-z0-9_\\-+/=])(?!${UUID}\\b)(?=[A-Za-z_\\-+/=]*\\d)[A-Za-z0-9_\\-+/=]{32,}`,
    'gi',
  ),
];

/** Longest text scrubbed; the rest is cut. */
const SCRUB_MAX = 2000;

/** Text safe to log or show: addresses and token-like values replaced. */
export const scrub = (text: string, max = SCRUB_MAX) =>
  TOKENS.reduce(
    (out, pattern) => out.replace(pattern, '[token]'),
    (text.length > max ? `${text.slice(0, max)}…` : text)
      .replace(QUERY_EMAIL, '[email]')
      .replace(SRS, '[email]')
      .replace(EMAIL, '[email]')
      .replace(PREFIXED_KEY, '[token]'),
  );

/** The id a client can quote to find a request's log line: Cloudflare's ray id. */
export const requestIdOf = (c?: Context<HonoContext>) => c?.req.header('cf-ray');

interface LogErrorOptions {
  /** The route, procedure or URL the error came from; scrubbed. */
  path?: string;
  /** The record the failed work was about (message, thread or connection id). */
  id?: string;
  /** The business the AI work was for; null for a mailbox on no business's domain. */
  org?: string | null;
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
  { path, id, org, release, level = 'error' }: LogErrorOptions = {},
) => {
  const requestId = requestIdOf(c);
  const error = err instanceof Error ? err : new Error(String(err));
  console[level](`Error in ${scrub(where)} handler`, {
    requestId,
    path: path && scrub(path),
    id,
    org,
    release,
    name: error.name,
    message: scrub(error.message),
    code: (error as { code?: unknown }).code,
    cause: error.cause instanceof Error ? scrub(error.cause.message) : undefined,
    // A provider's own code (e.g. not_found) on the cause, as it arrived, across RPC included.
    causeCode:
      error.cause instanceof Object && 'code' in error.cause ? error.cause.code : undefined,
    user: c?.var.sessionUser?.id.slice(0, 8),
  });
  return requestId;
};
