/** Gmail's push: Pub/Sub's webhook and the two queues behind it, wired through the google provider. */
import {
  gmailNotification,
  gmailSubscriptionConnection,
  verifyGmailPushToken,
} from '../gmail-push';
import { getServiceAccount } from '../factories/google-subscription.factory';
import { provisionMailboxPush } from '../brain';
import { getZeroAgent } from '../server-utils';
import { getNotificationsUrl } from '../utils';
import { EProviders } from '../../types';
import { env } from '../../env';
import { z } from 'zod';

declare module './types' {
  interface ProviderEnv {
    /** The queue push notifications wait in (wrangler `thread_queue`), e.g. `zero-mail-thread-queue-dev`. */
    GMAIL_HISTORY_QUEUE?: string;
    /** The queue push subscriptions are (re)made from (wrangler `subscribe_queue`). */
    GMAIL_SUBSCRIBE_QUEUE?: string;
  }
}

/** Pub/Sub push: checks Google's token, then queues the history signal; a 503 makes Pub/Sub retry. */
export const gmailPushWebhook = async (request: Request) => {
  const token = request.headers.get('Authorization')?.split(' ')[1];
  if (!token) return Response.json({ error: 'Unauthorized' }, { status: 401 });
  try {
    const serviceAccount = getServiceAccount();
    const isValid = await verifyGmailPushToken(
      token,
      getNotificationsUrl(EProviders.google),
      serviceAccount.client_email,
    ).catch(() => false);
    if (!isValid) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const notification = gmailNotification(
      await request.json(),
      request.headers.get('x-goog-pubsub-subscription-name') ?? undefined,
    );
    gmailSubscriptionConnection(notification.subscriptionName, serviceAccount.project_id);
    await env.thread_queue.send({ providerId: EProviders.google, ...notification });
  } catch (error) {
    console.error('[GOOGLE] push admission failed', {
      reason: error instanceof Error ? error.message : 'Unknown error',
    });
    return Response.json({ error: 'Push admission failed' }, { status: 503 });
  }
  return Response.json({ message: 'OK' });
};

const subscribeBody = z.object({ connectionId: z.string(), providerId: z.string() });
const historyBody = z.object({ subscriptionName: z.string() });

/** Wakes the mailbox a push named; retried until its Durable Object takes the signal. */
const signalHistory = async (msg: Message<unknown>) => {
  const body = historyBody.safeParse(msg.body);
  if (!body.success) {
    console.warn('[GOOGLE] dropped a malformed history message');
    return msg.ack();
  }
  try {
    const id = gmailSubscriptionConnection(
      body.data.subscriptionName,
      getServiceAccount().project_id,
    );
    await (await getZeroAgent(id)).signalMailboxHistory();
    msg.ack();
  } catch (error) {
    console.error('[GOOGLE] history signal failed', error);
    msg.retry();
  }
};

/** (Re)makes a mailbox's push subscription; provisionMailboxPush logs its own failures. */
const subscribe = async (msg: Message<unknown>) => {
  const body = subscribeBody.safeParse(msg.body);
  if (!body.success) {
    console.warn('[GOOGLE] dropped a malformed subscribe message');
    return msg.ack();
  }
  await provisionMailboxPush({ id: body.data.connectionId, providerId: body.data.providerId });
  msg.ack();
};

export const gmailPushQueues = {
  get names() {
    return [env.GMAIL_HISTORY_QUEUE, env.GMAIL_SUBSCRIBE_QUEUE].flatMap((name) =>
      name ? [name] : [],
    );
  },
  consume: async (batch: MessageBatch<unknown>) => {
    const handle = batch.queue === env.GMAIL_SUBSCRIBE_QUEUE ? subscribe : signalHistory;
    await Promise.all(batch.messages.map(handle));
  },
};
