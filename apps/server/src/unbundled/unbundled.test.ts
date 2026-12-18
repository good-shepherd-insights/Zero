import { Client, CfWorkerJsonSchemaValidator, OAuthError } from './mcp-client';
import { gateway, GatewayAuthenticationError } from './ai-gateway';
import { newWebSocketRpcSession } from './capnweb';
import { describe, expect, it } from 'vitest';

describe('unbundled dependency stand-ins', () => {
  it('load without side effects, can be extended, and fail loudly on use', () => {
    // agents extends the validator at module load; that must not throw.
    class Compatible extends CfWorkerJsonSchemaValidator {}
    expect(() => new Compatible()).toThrow(/Compatible is not bundled/);
    expect(() => new Client()).toThrow(/Client is not bundled/);
    expect(() => newWebSocketRpcSession()).toThrow(/capnweb is not bundled/);
    expect(() => Reflect.get(gateway, 'languageModel')).toThrow(/gateway provider is not bundled/);
  });

  it('never match error checks', () => {
    expect(OAuthError.isInstance(new Error('x'))).toBe(false);
    expect(GatewayAuthenticationError.isInstance(new Error('x'))).toBe(false);
  });
});
