// Replaces @modelcontextprotocol/client: agents' Agent always loads its MCP client manager, but
// this app connects to no MCP servers (none are ever added, so none are restored on start).
import { Unavailable, unavailable } from './unavailable';

export class Client extends Unavailable {}
export class SSEClientTransport extends Unavailable {}
export class StreamableHTTPClientTransport extends Unavailable {}
export class OAuthError extends Unavailable {}
export class RegistrationRejectedError extends Unavailable {}
export class SdkHttpError extends Unavailable {}
export class UnauthorizedError extends Unavailable {}
export class CfWorkerJsonSchemaValidator extends Unavailable {}
export const validateClientMetadataUrl = () => {
  throw unavailable('MCP client');
};
