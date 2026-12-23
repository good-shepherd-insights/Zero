import { beforeEach, describe, expect, it, vi } from 'vitest';

const { env, verifyGmailPushToken, provisionMailboxPush, signalMailboxHistory, getZeroAgent } =
  vi.hoisted(() => {
    const signalMailboxHistory = vi.fn();
    return {
      env: {
        GMAIL_HISTORY_QUEUE: 'history',
        GMAIL_SUBSCRIBE_QUEUE: 'subscribe',
        GOOGLE_S_ACCOUNT: JSON.stringify({ client_email: 'push@example.com', project_id: 'proj' }),
        thread_queue: { send: vi.fn() },
      },
      verifyGmailPushToken: vi.fn(),
      provisionMailboxPush: vi.fn(),
      signalMailboxHistory,
      getZeroAgent: vi.fn(async () => ({ signalMailboxHistory })),
    };
  });
vi.mock('../../env', () => ({ env }));
vi.mock('../brain', () => ({ provisionMailboxPush }));
vi.mock('../server-utils', () => ({ getZeroAgent }));
vi.mock('../gmail-push', async (original) => ({
  ...(await original<typeof import('../gmail-push')>()),
  verifyGmailPushToken,
}));
const { gmailPushQueues, gmailPushWebhook } = await import('./google-push');

const id = '12345678-1234-1234-1234-123456789abc';
const subscriptionName = `projects/proj/subscriptions/notifications__${id}`;

beforeEach(() => {
  vi.clearAllMocks();
  verifyGmailPushToken.mockResolvedValue(true);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

describe('the Gmail push webhook', () => {
  const push = (body: object, headers: Record<string, string> = { Authorization: 'Bearer t' }) =>
    gmailPushWebhook(
      new Request('https://api.test/push', { method: 'POST', headers, body: JSON.stringify(body) }),
    );
  const news = { historyId: '7', subscription: subscriptionName };

  it('queues what a push from Google says', async () => {
    expect((await push(news)).status).toBe(200);
    expect(verifyGmailPushToken).toHaveBeenCalledWith('t', expect.any(String), 'push@example.com');
    expect(env.thread_queue.send).toHaveBeenCalledExactlyOnceWith({
      providerId: 'google',
      historyId: '7',
      subscriptionName,
    });
  });

  it('refuses one without a token, or with a token that is not good', async () => {
    expect((await push(news, {})).status).toBe(401);
    verifyGmailPushToken.mockResolvedValueOnce(false);
    expect((await push(news)).status).toBe(401);
    verifyGmailPushToken.mockRejectedValueOnce(new Error('expired'));
    expect((await push(news)).status).toBe(401);
    expect(env.thread_queue.send).not.toHaveBeenCalled();
  });

  it('answers 503, so Google sends it again, when it cannot be queued', async () => {
    const other = subscriptionName.replace('proj', 'other');
    expect((await push({ ...news, subscription: other })).status).toBe(503);
    expect(env.thread_queue.send).not.toHaveBeenCalled();
    env.thread_queue.send.mockRejectedValueOnce(new Error('down'));
    expect((await push(news)).status).toBe(503);
  });
});

describe('the Gmail push queues', () => {
  const consume = async (queue: string, body: unknown) => {
    const message = { body, ack: vi.fn(), retry: vi.fn() };
    await gmailPushQueues.consume({ queue, messages: [message] } as never);
    return [message.ack.mock.calls.length, message.retry.mock.calls.length];
  };

  it('wakes the mailbox a push names, again until it takes it', async () => {
    expect(await consume('history', { subscriptionName })).toEqual([1, 0]);
    expect(getZeroAgent).toHaveBeenCalledWith(id);
    signalMailboxHistory.mockRejectedValueOnce(new Error('busy'));
    expect(await consume('history', { subscriptionName })).toEqual([0, 1]);
    expect(signalMailboxHistory).toHaveBeenCalledTimes(2);
  });

  it('makes a subscription from the subscribe queue only', async () => {
    expect(await consume('subscribe', { connectionId: id, providerId: 'google' })).toEqual([1, 0]);
    expect(provisionMailboxPush).toHaveBeenCalledExactlyOnceWith({ id, providerId: 'google' });
    expect(signalMailboxHistory).not.toHaveBeenCalled();
  });

  it('drops a message it cannot read, from either queue', async () => {
    for (const queue of gmailPushQueues.names) expect(await consume(queue, {})).toEqual([1, 0]);
    expect(getZeroAgent).not.toHaveBeenCalled();
    expect(provisionMailboxPush).not.toHaveBeenCalled();
  });
});
