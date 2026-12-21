/**
 * A person's own Gmail or Outlook linked through AI Inbx (./aiinbx-links): an AI Inbx mailbox
 * whose address and sign-in are theirs, covered by a paid plan.
 */
import { linkApps, linkedMailbox, unlinkAddress, unlinkFromPayer } from './aiinbx-links';
import { aiInbxLinkedRouter } from '../../trpc/routes/aiinbx-linked';
import { aiinbx, openAiInbx } from './aiinbx';
import { connection } from '../../db/schema';
import type { MailProvider } from './types';
import { eq } from 'drizzle-orm';

export const aiinbxLinked = {
  id: 'aiinbxLinked' as const,
  capabilities: {
    ...aiinbx.capabilities,
    connect: 'link',
    reconnect: 'link',
    heldByBusiness: false,
  },
  async open(conn, host) {
    const mailbox = await linkedMailbox(host.db, eq(connection.id, conn.id));
    if (!mailbox) throw new Error('Linked account record is missing');
    return openAiInbx(conn, host, {
      providerId: 'aiinbxLinked',
      linked: { payerId: mailbox.payerId },
    });
  },
  available: (env) => !!env.AIINBX_API_KEY && linkApps(env).size > 0,
  stores: aiinbx.stores,
  reactivate: aiinbx.reactivate,
  unregisterAddress: unlinkAddress,
  memberLeft: ({ userId, organizationId }) => unlinkFromPayer(userId, organizationId),
  setup: aiInbxLinkedRouter,
} satisfies MailProvider;
