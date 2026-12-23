/**
 * Email Sending events (Cloudflare Event Subscriptions -> Queue): bounces and complaints
 * count against the sending mailbox, which recordDeliveryProblem suspends at the threshold. Its
 * inbox is told of every email that couldn't be delivered.
 */
import { findMailboxByAddress, recordDeliveryProblem } from './mailboxes';
import { addressOf } from '../driver/outgoing-mime';
import { bounceNotice } from './bounce-notice';
import { stableId } from '../imap/imap-store';
import type { DB } from '../../db';
import { z } from 'zod';

// Only shown in the notice: one that is missing or odd must not lose the event.
const shown = z.string().optional().catch(undefined);

/** The fields of an event this reads; a queue message that doesn't match is not one. */
export const sendingEventSchema = z.object({
  type: z.string(),
  payload: z.object({
    /** Cloudflare's id for the event; a redelivery carries the same one. */
    eventId: z.string().optional(),
    sender: z.string().optional(),
    messageId: shown,
    recipient: shown,
    subject: shown,
    bounce: z.object({ type: z.string().optional(), reason: shown }).optional(),
  }),
  metadata: z.object({ eventTimestamp: shown }).optional().catch(undefined),
});
export type SendingEvent = z.infer<typeof sendingEventSchema>;

/** An Email Sending event's `type` is this prefix and its short name. */
const EVENT_PREFIX = 'cf.email.sending.';

/**
 * The Email Sending events that count against the sender, by short name (what a domain's
 * subscription asks for), each giving its problem code or null.
 */
const problems = new Map<string, (event: SendingEvent) => string | null>([
  ['message.complained', () => 'E_COMPLAINT'],
  // Soft bounces are the recipient's temporary trouble, not the sender's.
  ['message.bounced', (event) => (event.payload.bounce?.type === 'hard' ? 'E_HARD_BOUNCE' : null)],
]);
export const SUBSCRIBED_EVENTS = [...problems.keys()];

/** The problem code an event counts as, or null when it says nothing about the sender. */
export const problemCode = (event: SendingEvent) => {
  if (!event.type.startsWith(EVENT_PREFIX)) return null;
  return problems.get(event.type.slice(EVENT_PREFIX.length))?.(event) ?? null;
};

export const handleSendingEvent = async (
  db: DB,
  event: SendingEvent,
  hooks: {
    /** Files mail in a mailbox, once however often it is given the same. */
    deliver: (connectionId: string, raw: Uint8Array) => Promise<unknown>;
    /** Hears of a mailbox this event suspended. */
    onSuspended: (connectionId: string) => void;
  },
) => {
  const code = problemCode(event);
  const undelivered = event.type === `${EVENT_PREFIX}message.bounced`;
  const { sender: from, eventId, bounce, ...sent } = event.payload;
  if (!(code || undelivered) || !from) return;
  const sender = addressOf(from);
  const mailbox = await findMailboxByAddress(db, sender);
  if (!mailbox) return;
  const { connectionId } = mailbox;
  // Hashed: it is logged, and a recipient's address isn't.
  const id =
    eventId ?? (sent.messageId && stableId('event.', `${sent.messageId} ${sent.recipient}`));
  if (!id) return console.warn('[cloudflare-mail] sending event without an id', { connectionId });
  if (code) {
    if (await recordDeliveryProblem(db, connectionId, code, id)) hooks.onSuspended(connectionId);
    // A redelivery logs again; its id shows it is the same event.
    console.log('[cloudflare-mail] delivery problem', { connectionId, code, id });
  }
  if (undelivered)
    await hooks.deliver(
      connectionId,
      bounceNotice({ ...sent, ...bounce, id, sender, at: event.metadata?.eventTimestamp }),
    );
};
