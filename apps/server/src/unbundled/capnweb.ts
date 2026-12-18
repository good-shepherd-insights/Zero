// Replaces capnweb: agents uses it only when a socket asks for ?__agents_transport=capnweb,
// which this app's client never does.
import { Unavailable, unavailable } from './unavailable';

export class RpcTarget extends Unavailable {}
export const newWebSocketRpcSession = () => {
  throw unavailable('capnweb');
};
