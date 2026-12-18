/**
 * Opens a hosted mailbox: the record, its route, the user's default mailbox, a first sync and the
 * welcome message. Used by the signup forms and by the connect webhook, which opens the mailbox
 * the customer asked for once their domain goes live.
 */
import { createHostedMailbox, MailboxTakenError } from './mailboxes';
import type { MailProviderId } from '../mail-providers/ids';
import { domainSetup, isReservedAddress } from './domains';
import { getZeroAgent, getZeroDB } from '../server-utils';
import { welcomeConfig, welcomeMessage } from './welcome';
import { connection } from '../../db/schema';
import type { ZeroEnv } from '../../env';
import { logError } from '../log-error';
import type { DB } from '../../db';
import { eq } from 'drizzle-orm';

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
    providerId: MailProviderId;
    /** Files the configured welcome message; off for mail the business didn't ask to greet. */
    welcome: boolean;
    register?: (db: DB, address: string) => Promise<void>;
  },
) => {
  const { welcome, register, later, ...mailbox } = input;
  const { id, address } = await withDb(async (db) => {
    const created = await createHostedMailbox(db, { ...mailbox, name: mailbox.name || null });
    try {
      await register?.(db, created.address);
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
  const zdb = await getZeroDB(input.userId);
  const user = await zdb.findUser();
  if (!user?.defaultConnectionId) await zdb.updateUser({ defaultConnectionId: id });
  const work = welcomeMailbox(env, id, address, input.name, welcome);
  if (later) later(work);
  else await work;
  return { id, address };
};

/** A Cloudflare mailbox, routed by Email Routing on its live domain. */
export const openMailbox = async (
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>,
  env: ZeroEnv,
  input: OpenInput,
) => {
  // Every way a Cloudflare mailbox is opened (signup, team invite, domain webhook) passes here.
  if (isReservedAddress(env, input.address))
    throw new MailboxTakenError('This address is already taken');
  return openHostedMailbox(withDb, env, {
    ...input,
    providerId: 'cloudflare',
    welcome: true,
    register: (db, address) => domainSetup(db, env).registerAddress(address),
  });
};

/** First sync, so folders exist before mail arrives, then the welcome message. Never throws. */
const welcomeMailbox = async (
  env: ZeroEnv,
  id: string,
  address: string,
  name: string | null | undefined,
  welcomed: boolean,
) => {
  try {
    // Opens the mailbox once so its folders exist before the first message arrives.
    await (await getZeroAgent(id)).retryMailboxSync();
  } catch (error) {
    logError('hosted-mail mailbox warm-up', error, undefined, { level: 'warn' });
  }
  const welcome = welcomed && welcomeConfig(env);
  if (welcome) {
    try {
      const raw = welcomeMessage(welcome, { connectionId: id, address, name });
      await (await getZeroAgent(id)).deliverMail(raw);
    } catch (error) {
      // The mailbox works without it; don't fail creation over a greeting.
      logError('hosted-mail welcome message', error, undefined, { level: 'warn' });
    }
  }
};
