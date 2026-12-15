/**
 * Email Routing handler: routes each inbound message to its mailbox's ZeroDriver DO, which
 * stores and indexes it (idempotently, as Cloudflare may redeliver). Returns false when no
 * hosted mailbox has the address; any other failure throws, so the sending server retries later.
 */
import { findMailboxByAddress } from './mailboxes';
import { getZeroAgent } from '../server-utils';
import type { ZeroEnv } from '../../env';
import { createDb } from '../../db';

/** Cloudflare Email Routing accepts messages up to 25 MiB. */
const MAX_MESSAGE_BYTES = 25 * 1024 * 1024;

export const handleInboundEmail = async (
  message: ForwardableEmailMessage,
  env: ZeroEnv,
): Promise<boolean> => {
  const recipient = message.to.trim().toLowerCase();
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  let mailbox: Awaited<ReturnType<typeof findMailboxByAddress>>;
  try {
    mailbox = await findMailboxByAddress(db, recipient);
  } finally {
    await conn.end();
  }
  if (!mailbox) return false;
  if (message.rawSize > MAX_MESSAGE_BYTES) {
    message.setReject('Message too large');
    return true;
  }
  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
  const agent = await getZeroAgent(mailbox.connectionId);
  const result = await agent.deliverMail(raw);
  console.log('[cloudflare-mail] delivered', {
    connectionId: mailbox.connectionId,
    created: result.created,
  });
  return true;
};
