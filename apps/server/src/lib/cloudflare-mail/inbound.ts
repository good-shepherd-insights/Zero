/**
 * Email Routing handler: routes each inbound message to its mailbox's ZeroDriver DO, which
 * stores and indexes it (idempotently, as Cloudflare may redeliver). Returns false when no
 * Cloudflare mailbox has the address (another provider's mailbox never takes Routing mail); any
 * other failure throws, so the sending server retries later.
 */
import { findMailboxesByAddress } from './mailboxes';
import { getZeroAgent } from '../server-utils';
import type { ZeroEnv } from '../../env';
import { createDb } from '../../db';

export const handleInboundEmail = async (
  message: ForwardableEmailMessage,
  env: ZeroEnv,
): Promise<boolean> => {
  const recipient = message.to.trim().toLowerCase();
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  let mailbox: Awaited<ReturnType<typeof findMailboxesByAddress>>[number] | undefined;
  try {
    [mailbox] = await findMailboxesByAddress(db, [recipient], 'cloudflare');
  } finally {
    await conn.end();
  }
  if (!mailbox) return false;
  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
  const agent = await getZeroAgent(mailbox.connectionId);
  const result = await agent.deliverMail(raw);
  console.log('[cloudflare-mail] delivered', {
    connectionId: mailbox.connectionId,
    created: result.created,
  });
  return true;
};
