/**
 * Opens a hosted mailbox on a live domain: the record, its route, the user's default mailbox,
 * a first sync and the welcome message. Used by the signup form and by the connect webhook,
 * which opens the mailbox the customer asked for once their domain goes live.
 */
import { createCloudflareMailbox } from './mailboxes';
import { getZeroAgent, getZeroDB } from '../server-utils';
import { welcomeConfig, welcomeMessage } from './welcome';
import { connection } from '../../db/schema';
import { domainSetup } from './domains';
import type { ZeroEnv } from '../../env';
import type { DB } from '../../db';
import { eq } from 'drizzle-orm';

export const openMailbox = async (
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>,
  env: ZeroEnv,
  input: {
    userId: string;
    address: string;
    domain: string;
    name?: string | null;
    /** Runs the first sync and welcome after the caller has replied, when it can't wait. */
    later?: (work: Promise<unknown>) => void;
  },
) => {
  const { userId, address, domain } = input;
  const { id } = await withDb(async (db) => {
    const created = await createCloudflareMailbox(db, {
      userId,
      address,
      domain,
      name: input.name || null,
      dailySendLimit: Number(env.CLOUDFLARE_MAIL_DAILY_SEND_LIMIT) || 10,
      monthlySendLimit: Number(env.CLOUDFLARE_MAIL_MONTHLY_SEND_LIMIT) || 100,
    });
    try {
      await domainSetup(db, env).registerAddress(address);
    } catch (error) {
      // Without a route the mailbox could never receive mail: don't keep it.
      await db.delete(connection).where(eq(connection.id, created.id));
      throw error;
    }
    return created;
  });
  const zdb = await getZeroDB(userId);
  const user = await zdb.findUser();
  if (!user?.defaultConnectionId) await zdb.updateUser({ defaultConnectionId: id });
  const work = welcomeMailbox(env, id, address, input.name);
  if (input.later) input.later(work);
  else await work;
  return { id, address };
};

/** First sync, so folders exist before mail arrives, then the welcome message. Never throws. */
const welcomeMailbox = async (env: ZeroEnv, id: string, address: string, name?: string | null) => {
  try {
    // Opens the mailbox once so its folders exist before the first message arrives.
    await (await getZeroAgent(id)).retryMailboxSync();
  } catch (error) {
    console.warn('[cloudflare-mail] mailbox warm-up failed', String(error));
  }
  const welcome = welcomeConfig(env);
  if (welcome) {
    try {
      const raw = welcomeMessage(welcome, { connectionId: id, address, name });
      await (await getZeroAgent(id)).deliverMail(raw);
    } catch (error) {
      // The mailbox works without it; don't fail creation over a greeting.
      console.warn('[cloudflare-mail] welcome message failed', String(error));
    }
  }
};
