import type { MiddlewareHandler } from 'hono';

/**
 * The MCP server and its OAuth endpoints: better-auth's mcp plugin (1.2.10) serves
 * /mcp/{authorize,token,register,get-session} and /.well-known/oauth-authorization-server
 * under /api/auth, and main.ts serves discovery at the root too.
 * shortcut: closed unless MCP_ENABLED is 'true', because that plugin lets any site register a
 * client and get mail access with no consent screen; open it once auth asks for consent.
 */
const MCP_PATH =
  /^\/(sse|mcp)(\/|$)|^\/api\/auth\/(.*\/)?(mcp|\.well-known)(\/|$)|^\/\.well-known\//i;

/** The path as a router may read it: percent-decoded, repeated slashes collapsed. */
const normalize = (path: string) => {
  try {
    return decodeURIComponent(path).replace(/\/{2,}/g, '/');
  } catch {
    return undefined;
  }
};

export const mcpClosed = (path: string, enabled: string | undefined) => {
  if (enabled === 'true') return false;
  const normal = normalize(path);
  return normal === undefined || MCP_PATH.test(normal);
};

/** 404 for every MCP path while MCP is off; `enabled` is read per request. */
export const mcpGate =
  (enabled: () => string | undefined): MiddlewareHandler =>
  async (c, next) =>
    mcpClosed(c.req.path, enabled()) ? c.notFound() : next();
