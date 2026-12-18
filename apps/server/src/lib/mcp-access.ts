/**
 * The MCP server and its OAuth endpoints (client registration, authorize, token, discovery).
 * shortcut: closed unless MCP_ENABLED is 'true', because better-auth's MCP plugin lets any
 * site register a client and get mail access with no consent screen; open it once auth asks
 * for consent.
 */
const MCP_PATH =
  /^\/(sse|mcp)(\/|$)|^\/api\/auth\/mcp\/|^\/\.well-known\/oauth-authorization-server(\/|$)/;

export const mcpClosed = (path: string, enabled: string | undefined) =>
  enabled !== 'true' && MCP_PATH.test(path);
