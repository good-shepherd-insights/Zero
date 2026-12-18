// Replaces @ai-sdk/gateway: ai uses it as the default provider for string model ids; every
// model here is a provider object from lib/ai-models.ts, so it is never reached.
import { Unavailable, unavailable } from './unavailable';

export class GatewayError extends Unavailable {}
export class GatewayAuthenticationError extends Unavailable {}
export const gateway = new Proxy(
  {},
  {
    get() {
      throw unavailable('The AI gateway provider');
    },
  },
);
export const createGateway = () => gateway;
