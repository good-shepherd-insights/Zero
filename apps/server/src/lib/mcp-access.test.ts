import { describe, expect, it } from 'vitest';
import { mcpClosed } from './mcp-access';

const MCP = [
  '/sse',
  '/sse/message',
  '/mcp',
  '/mcp/thinking/sse',
  '/api/auth/mcp/register',
  '/api/auth/mcp/authorize',
  '/api/auth/mcp/token',
  '/api/auth/mcp/get-session',
  '/.well-known/oauth-authorization-server',
];
const OTHER = ['/api/auth/sign-in/email', '/api/trpc/mail.get', '/mcpx', '/ssex', '/ai/call'];

describe('mcpClosed', () => {
  it('closes every MCP and MCP OAuth path unless MCP is enabled', () => {
    for (const path of MCP) {
      expect(mcpClosed(path, undefined), path).toBe(true);
      expect(mcpClosed(path, ''), path).toBe(true);
      expect(mcpClosed(path, 'true'), path).toBe(false);
    }
  });

  it('leaves the rest of the app alone', () => {
    for (const path of OTHER) expect(mcpClosed(path, undefined), path).toBe(false);
  });
});
