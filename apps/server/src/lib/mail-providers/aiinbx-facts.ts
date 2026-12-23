import { connection, hostedMailbox } from '../../db/schema';
import { aiInbxPages } from '../driver/aiinbx';
import { withDb } from '../server-utils';
import { eq } from 'drizzle-orm';
import { env } from '../../env';

const EVENTS = ['email.unsubscribed', 'email.bounced', 'email.complained'] as const;
const DAYS = 30;

const count = async (items: AsyncIterable<unknown>) => {
  let total = 0;
  for await (const _ of items) total++;
  return total;
};

/**
 * Logs what sending without AI Inbx's own unsubscribe link depends on, in numbers and yes or no:
 * whether our webhook gets `EVENTS`, how many there were, and whether each mailbox's address is in
 * a space, which only a key with full rights can have put it in. Reads only.
 * shortcut: for choosing how held mail is stopped, remove once outreach sends its own link.
 */
export const logOutreachFacts = async (apiKey: string) => {
  const { host } = new URL(env.VITE_PUBLIC_BACKEND_URL);
  const subscribed = new Set<string>();
  for await (const endpoint of aiInbxPages<{
    url: string;
    enabled: boolean;
    subscriptions: string[];
  }>(apiKey, '/webhook-endpoints'))
    if (endpoint.enabled && new URL(endpoint.url).host === host)
      for (const type of endpoint.subscriptions) subscribed.add(type);
  const after = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const events: Record<string, { subscribed: boolean; happened: number }> = {};
  for (const type of EVENTS)
    events[type] = {
      subscribed: subscribed.has(type),
      happened: await count(aiInbxPages(apiKey, '/events', { type, after })),
    };
  const assigned = new Set<string>();
  for await (const { address, space_id } of aiInbxPages<{
    address: string;
    space_id: string | null;
  }>(apiKey, '/addresses'))
    if (space_id) assigned.add(address.toLowerCase());
  const mailboxes = await withDb((db) =>
    db
      .select({ address: hostedMailbox.address })
      .from(hostedMailbox)
      .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
      .where(eq(connection.providerId, 'aiinbx')),
  );
  console.info('[aiinbx] outreach facts', {
    events,
    mailboxes: mailboxes.length,
    outsideSpace: mailboxes.filter(({ address }) => !assigned.has(address)).length,
  });
};
