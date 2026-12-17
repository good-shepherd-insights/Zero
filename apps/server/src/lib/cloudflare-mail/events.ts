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
    sender: z.string().optional(),
    bounce: z.object({ type: z.string().optional() }).optional(),
  }),
});
type SendingEvent = z.infer<typeof sendingEventSchema>;

/** The Email Sending events a domain's subscription delivers: the ones problemCode reads. */
export const SUBSCRIBED_EVENTS = ['message.bounced', 'message.complained'];

/** The problem code an event counts as, or null when it says nothing about the sender. */
export const problemCode = (event: SendingEvent) => {
  if (event.type === 'cf.email.sending.message.complained') return 'E_COMPLAINT';
  // Soft bounces are the recipient's temporary trouble, not the sender's.
  if (event.type === 'cf.email.sending.message.bounced' && event.payload.bounce?.type === 'hard')
    return 'E_HARD_BOUNCE';
  return null;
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
  if (await recordDeliveryProblem(db, mailbox.connectionId, code))
    onSuspended(mailbox.connectionId);
  console.log('[cloudflare-mail] delivery problem', { connectionId: mailbox.connectionId, code });
};
