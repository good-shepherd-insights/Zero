/**
 * Opens a hosted mailbox: the record, its route, the user's default mailbox, a first sync and the
 * welcome message. Used by the signup forms and by the connect webhook, which opens the mailbox
 * the customer asked for once their domain goes live.
 */
import {
  createHostedMailbox,
  MailboxTakenError,
  transitionMailbox,
  type LinkedAccount,
  type MailboxStatus,
} from './mailboxes';
import {
  practiceConfig,
  practiceIds,
  practiceMessages,
  type BusinessFacts,
} from '../practice/practice';
import { connection, hostedMailbox, user } from '../../db/schema';
import type { MailProviderId } from '../mail-providers/ids';
import { domainSetup, isReservedAddress } from './domains';
import { getZeroAgent, getZeroDB } from '../server-utils';
import { welcomeConfig, welcomeMessage } from './welcome';
import { normalizeMessageId } from '../imap/imap-store';
import { removeMailboxes } from '../remove-mailbox';
import { writeLetters } from '../practice/write';
import { and, eq, inArray } from 'drizzle-orm';
import type { ZeroEnv } from '../../env';
import { logError } from '../log-error';
import type { DB } from '../../db';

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
    status?: MailboxStatus;
    linked?: LinkedAccount;
    /** Files practice mail, written for the business from these facts where AI is on. */
    practice?: BusinessFacts;
  },
) => {
  const { welcome, register, later, practice, ...mailbox } = input;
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
  const work = welcomeMailbox(
    env,
    id,
    address,
    input.name,
    welcome,
    practice && { userId: input.userId, facts: practice },
  );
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
  if (isReservedAddress(env, input.address)) throw new MailboxTakenError('addressTaken');
  return openHostedMailbox(withDb, env, {
    ...input,
    providerId: 'cloudflare',
    welcome: true,
    register: (db, address) => domainSetup(db, env).registerAddress(address),
  });
};

/**
 * A mailbox on the owner's own domain while it still connects (sign-up's last step): no route and
 * no welcome, only practice mail, and it sends nothing (assertSendable). The connect webhook turns
 * it on with activatePendingMailbox once the domain is live.
 */
export const openPendingMailbox = async (
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>,
  env: ZeroEnv,
  input: OpenInput & { business?: BusinessFacts },
) => {
  if (isReservedAddress(env, input.address)) throw new MailboxTakenError('addressTaken');
  const { business, ...mailbox } = input;
  // Others' pending mailboxes on the domain stay: only domain.live proves who owns it.
  const mine = await withDb(async (db) => {
    const [row] = await db
      .select({ id: connection.id, address: hostedMailbox.address })
      .from(hostedMailbox)
      .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
      .where(
        and(
          eq(hostedMailbox.address, input.address.toLowerCase()),
          eq(hostedMailbox.status, 'pending'),
          eq(connection.userId, input.userId),
        ),
      );
    return row;
  });
  // Already opened (a retried finish): sign-up carries on with it, and files what practice mail
  // the first try couldn't.
  if (mine) {
    const practice = { userId: input.userId, facts: business ?? {} };
    const work = welcomeMailbox(env, mine.id, mine.address, input.name, false, practice);
    if (input.later) input.later(work);
    else await work;
    return mine;
  }
  return openHostedMailbox(withDb, env, {
    ...mailbox,
    providerId: 'cloudflare',
    welcome: false,
    status: 'pending',
    practice: business ?? {},
  });
};

/** The domain went live for its owner: their pending mailbox gets its route and welcome. */
export const activatePendingMailbox = async (
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>,
  env: ZeroEnv,
  mailbox: { connectionId: string; address: string; name?: string | null },
  later?: (work: Promise<unknown>) => void,
) => {
  const activated = await withDb(async (db) => {
    await domainSetup(db, env).registerAddress(mailbox.address);
    return transitionMailbox(db, mailbox.connectionId, 'pending', 'active');
  });
  if (!activated) return;
  const work = welcomeMailbox(env, mailbox.connectionId, mailbox.address, mailbox.name, true);
  if (later) later(work);
  else await work;
};

/** Removes pending mailboxes (`ids`) and all they hold; a default among them is unset. */
export const removePendingMailboxes = async (
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>,
  ids: string[],
) => {
  if (!ids.length) return;
  await withDb((db) =>
    db
      .update(user)
      .set({ defaultConnectionId: null })
      .where(inArray(user.defaultConnectionId, ids)),
  );
  await removeMailboxes(ids, () =>
    withDb((db) => db.delete(connection).where(inArray(connection.id, ids))),
  );
};

/** First sync, so folders exist before mail arrives, then the welcome message. Never throws. */
const welcomeMailbox = async (
  env: ZeroEnv,
  id: string,
  address: string,
  name: string | null | undefined,
  welcomed: boolean,
  practice?: { userId: string; facts: BusinessFacts },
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
  if (practice) {
    try {
      const agent = await getZeroAgent(id);
      await agent.createLabel({ name: practiceConfig.label }, { kind: 'tag' });
      const label = (await agent.getUserLabels()).find((l) => l.name === practiceConfig.label);
      // A retried open files only what is missing: a rewritten letter is other mail to `deliver`,
      // so one the owner archived or binned would come back as a second copy.
      const tagged = label
        ? (await agent.listThreads({ folder: '', labelIds: [label.id] })).threads
        : [];
      const threads = await Promise.all(tagged.map((thread) => agent.getThread(thread.id)));
      const filed = threads.flatMap(({ messages }) =>
        messages.map((message) => normalizeMessageId(message.messageId)),
      );
      const missing = practiceIds({ connectionId: id, address }).map(
        (messageId) => !filed.includes(normalizeMessageId(messageId)),
      );
      if (!missing.includes(true)) return;
      // Its mailbox is on no business yet (the domain still connects): the scope has no org.
      const scope = { orgId: null, connectionId: id, userId: practice.userId };
      const letters = await writeLetters(scope, practice.facts);
      const business = practice.facts.name;
      const raws = practiceMessages({ connectionId: id, address, business }, letters).filter(
        (_, i) => missing[i],
      );
      // Tagged on arrival: a later modifyLabels with a keyword label never reaches the DO's index.
      await Promise.all(raws.map((raw) => agent.deliverMail(raw, label ? [label.id] : [])));
    } catch (error) {
      logError('hosted-mail practice mail', error, undefined, { level: 'warn' });
    }
  }
};
