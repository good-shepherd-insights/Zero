/**
 * Opens a hosted mailbox: the record, its route, the user's default mailbox, a first sync and the
 * welcome message. Used by the signup forms and by the connect webhook, which opens the mailbox
 * the customer asked for once their domain goes live.
 */
import { createHostedMailbox } from './mailboxes';
import { getZeroAgent, getZeroDB } from '../server-utils';
import { welcomeConfig, welcomeMessage } from './welcome';
import { connection } from '../../db/schema';
import { domainSetup } from './domains';
import type { ZeroEnv } from '../../env';
import type { DB } from '../../db';
import { eq } from 'drizzle-orm';
import { logError } from '../log-error';

type OpenInput = {
  userId: string;
  address: string;
  domain: string;
  name?: string | null;
  /** Runs the first sync and welcome after the caller has replied, when it can't wait. */
  later?: (work: Promise<unknown>) => void;
};

/**
 * Any hosted provider's mailbox: the record, the user's default mailbox, a first sync and the
 * welcome message. `register` routes the address to it, inside the create; a failure undoes it.
 */
export const openHostedMailbox = async (
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>,
  env: ZeroEnv,
  input: OpenInput & {
    providerId: string;
    register?: (db: DB, address: string) => Promise<void>;
  },
): Promise<{ id: string; address: string }> => {
  const { userId, register } = input;
  const { id, address } = await withDb(async (db) => {
    const created = await createHostedMailbox(db, {
      userId,
      address: input.address,
      domain: input.domain,
      name: input.name || null,
      providerId: input.providerId,
    });
    if (!register) return created;
    try {
      await register(db, created.address);
    } catch (error) {
      // Without a route the mailbox could never receive mail: don't keep it.
      await db
        .delete(connection)
        .where(eq(connection.id, created.id))
        .catch((cleanup) => logError('hosted mailbox cleanup after a failed route', cleanup));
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

/** A Cloudflare mailbox, routed by Email Routing on its live domain. */
export const openMailbox = (
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>,
  env: ZeroEnv,
  input: OpenInput,
) =>
  openHostedMailbox(withDb, env, {
    ...input,
    providerId: 'cloudflare',
    register: (db, address) => domainSetup(db, env).registerAddress(address),
  });

/** First sync, so folders exist before mail arrives, then the welcome message. Never throws. */
const welcomeMailbox = async (env: ZeroEnv, id: string, address: string, name?: string | null) => {
  try {
    // Opens the mailbox once so its folders exist before the first message arrives.
    await (await getZeroAgent(id)).retryMailboxSync();
  } catch (error) {
    logError('cloudflare-mail mailbox warm-up', error, undefined, { level: 'warn' });
  }
  const welcome = welcomeConfig(env);
  if (welcome) {
    try {
      const raw = welcomeMessage(welcome, { connectionId: id, address, name });
      await (await getZeroAgent(id)).deliverMail(raw);
    } catch (error) {
      // The mailbox works without it; don't fail creation over a greeting.
      logError('cloudflare-mail welcome message', error, undefined, { level: 'warn' });
    }
  }
};
