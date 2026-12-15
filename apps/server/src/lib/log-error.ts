import type { HonoContext } from '../ctx';
import type { Context } from 'hono';

const EMAIL = /[^\s<>"'@]+@[^\s<>"'@]+\.[^\s<>"'@]+/g;
// Bearer values, and long key-like runs (API keys, JWT parts, signed tokens).
const TOKEN = /\b(?:Bearer\s+\S+|[A-Za-z0-9_-]{32,})/g;

/** Text safe to log or show: addresses and token-like values replaced. */
export const scrub = (text: string) => text.replace(EMAIL, '[email]').replace(TOKEN, '[token]');

/** The id a client can quote to find a request's log line: Cloudflare's ray id. */
export const requestIdOf = (c?: Context<HonoContext>) => c?.req.header('cf-ray');

/**
 * Logs an error without its data (which can hold tokens or mail), scrubbed, and returns the
 * request id a client can quote.
 */
export const logError = (where: string, err: unknown, c?: Context<HonoContext>, path?: string) => {
  const requestId = requestIdOf(c) ?? crypto.randomUUID();
  const error = err instanceof Error ? err : new Error(String(err));
  console.error(`Error in ${where} handler`, {
    requestId,
    path,
    name: error.name,
    message: scrub(error.message),
    code: (error as { code?: unknown }).code,
    cause: error.cause instanceof Error ? scrub(error.cause.message) : undefined,
    user: c?.var.sessionUser?.id.slice(0, 8),
  });
  return requestId;
};
