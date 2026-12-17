/**
 * Email Sending events (Cloudflare Event Subscriptions -> Queue): bounces and complaints
 * count against the sending mailbox, which recordDeliveryProblem suspends at the threshold.
 */
import { findMailboxByAddress, recordDeliveryProblem } from './mailboxes';
import { addressOf } from '../driver/outgoing-mime';
import type { DB } from '../../db';
import { z } from 'zod';

/** The fields of an event this reads; a queue message that doesn't match is not one. */
export const sendingEventSchema = z.object({
  type: z.string(),
  payload: z.object({
    /** Cloudflare's id for the event; a redelivery carries the same one. */
    eventId: z.string().optional(),
    sender: z.string().optional(),
    bounce: z.object({ type: z.string().optional() }).optional(),
  }),
});
type SendingEvent = z.infer<typeof sendingEventSchema>;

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

/** `onSuspended` hears of a mailbox this event suspended. */
export const handleSendingEvent = async (
  db: DB,
  event: SendingEvent,
  onSuspended: (connectionId: string) => void,
) => {
  const code = problemCode(event);
  if (!code || !event.payload.sender) return;
  const mailbox = await findMailboxByAddress(db, addressOf(event.payload.sender));
  if (!mailbox) return;
  if (await recordDeliveryProblem(db, mailbox.connectionId, code, event.payload.eventId))
    onSuspended(mailbox.connectionId);
  // A redelivery logs again; its eventId shows it is the same event.
  console.log('[cloudflare-mail] delivery problem', {
    connectionId: mailbox.connectionId,
    code,
    eventId: event.payload.eventId,
  });
};
