import { mcpClosed, mcpGate } from './mcp-access';
import { describe, expect, it } from 'vitest';
import { Hono } from 'hono';

const MCP = [
  '/sse',
  '/sse/',
  '/sse/message',
  '/mcp',
  '/mcp/',
  '/mcp/thinking/sse',
  '/api/auth/mcp/register',
  '/api/auth/mcp/authorize',
  '/api/auth/mcp/token',
  '/api/auth/mcp/get-session',
  '/api/auth/mcp/userinfo',
  '/api/auth/mcp/jwks',
  '/api/auth/.well-known/oauth-authorization-server',
  '/api/auth/.well-known/openid-configuration',
  '/.well-known/oauth-authorization-server',
  '/.well-known/oauth-protected-resource',
  '/api/auth//mcp/register',
  '//api//auth//mcp//register',
  '/api/auth/%6Dcp/register',
  '/api/auth/%2e%2e/%zz',
];
const OTHER = [
  '/api/auth/sign-in/email',
  '/api/auth/get-session',
  '/api/trpc/mail.get',
  '/mcpx',
  '/ssex',
  '/ai/call',
];

describe('mcpClosed', () => {
  it('closes every MCP and MCP OAuth path unless MCP is enabled', () => {
    for (const path of MCP) {
      expect(mcpClosed(path, undefined), path).toBe(true);
      expect(mcpClosed(path, ''), path).toBe(true);
    }
    expect(mcpClosed('/api/auth/mcp/register', 'true')).toBe(false);
  });

  it('leaves the rest of the app alone', () => {
    for (const path of OTHER) expect(mcpClosed(path, undefined), path).toBe(false);
  });
});

describe('mcpGate', () => {
  const app = (enabled?: string) =>
    new Hono()
      .use(
        '*',
        mcpGate(() => enabled),
      )
      .all('/api/auth/*', (c) => c.text('auth'))
      .all('*', (c) => c.text('app'));

  it('answers 404 before the auth handler, double slashes included', async () => {
    for (const path of ['/api/auth//mcp/register', '/api/auth/mcp/register', '/sse'])
      expect((await app().request(path, { method: 'POST' })).status, path).toBe(404);
    expect(await (await app().request('/api/auth/sign-in/email')).text()).toBe('auth');
  });

  it('opens when MCP_ENABLED is true', async () => {
    expect(await (await app('true').request('/api/auth/mcp/register')).text()).toBe('auth');
  });
});
