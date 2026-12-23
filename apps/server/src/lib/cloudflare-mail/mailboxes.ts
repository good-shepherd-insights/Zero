/** Postgres access for hosted mailboxes' tenant records, whichever provider carries their mail. */
import { hostedAddress, hostedDeliveryEvent, hostedMailbox, connection } from '../../db/schema';
import { and, count, eq, gte, inArray, isNull, lt, ne, sql, type SQL } from 'drizzle-orm';
import type { HostedMailboxSettings, HostedMailboxHooks } from '../driver/cloudflare';
import { assertMailboxAllowance, MailboxLimitError } from '../usage';
import { ReasonError, type ErrorReason } from '../error-reasons';
import { isExtraAddress, lockAddress } from './extra-addresses';
import type { MailProviderId } from '../mail-providers/ids';
import { HOSTED_TOKEN_MARKER } from '../connection-status';
import { unionAll } from 'drizzle-orm/pg-core';
import { uncached, type DB } from '../../db';
import { envInt } from '../env-values';
import { env } from '../../env';

/** Recent delivery problems (hard bounces, complaints) before sending is suspended. */
export const suspendAfterProblems = () => envInt(env.HOSTED_SUSPEND_AFTER_PROBLEMS, 5);
/** Days a delivery problem counts, and its event's id is kept to ignore a redelivery of it. */
export const deliveryEventRetentionDays = () =>
  envInt(env.HOSTED_DELIVERY_EVENT_RETENTION_DAYS, 14);

/** What pauses a mailbox's sending: this many problems within this many days. */
export const pauseRule = () => ({
  problems: suspendAfterProblems(),
  days: deliveryEventRetentionDays(),
});

export type MailboxStatus = (typeof hostedMailbox.$inferSelect)['status'];

/** Each mailbox status and the statuses it may move to; nothing else is a legal transition. */
const MAILBOX_TRANSITIONS = {
  pending: ['active'],
  active: ['suspended'],
  suspended: ['active'],
} as const satisfies Record<MailboxStatus, readonly MailboxStatus[]>;

type MailboxTransition<From extends MailboxStatus> = (typeof MAILBOX_TRANSITIONS)[From][number];

/** The address can't be opened; `reason` says why, for the user. */
export class MailboxTakenError extends Error {
  readonly reason: Extract<ErrorReason, 'addressTaken' | 'addressAlreadyYours'>;
  constructor(reason: MailboxTakenError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

/** A mailbox open, with its known refusals as reasons the client shows. */
export const opening = async <T>(open: () => Promise<T>) => {
  try {
    return await open();
  } catch (error) {
    if (error instanceof MailboxTakenError) throw new ReasonError(error.reason);
    if (error instanceof MailboxLimitError) throw new ReasonError('mailboxLimit');
    throw error;
  }
};

/** A linked account: who pays, the provider's id for it, and where it signs in. */
export type LinkedAccount = {
  payerId: string;
  linkedId: string;
  linkedAccount: 'google' | 'microsoft';
};

export const createHostedMailbox = async (
  db: DB,
  input: {
    userId: string;
    address: string;
    domain: string;
    name: string | null;
    /** The hosted provider the mailbox sends and receives through. */
    providerId: MailProviderId;
    status?: MailboxStatus;
    /** For a person's own account linked through the provider. */
    linked?: LinkedAccount;
  },
) => {
  const { providerId, linked } = input;
  const now = new Date();
  const address = input.address.toLowerCase();
  const created = db.transaction(async (tx) => {
    await lockAddress(tx, address);
    const taken = await tx.query.hostedMailbox.findFirst({
      where: eq(hostedMailbox.address, address),
    });
    if (taken || (await isExtraAddress(tx, address))) throw new MailboxTakenError('addressTaken');
    const clash = await tx.query.connection.findFirst({
      where: and(eq(connection.userId, input.userId), eq(connection.email, address)),
    });
    if (clash) throw new MailboxTakenError('addressAlreadyYours');
    await assertMailboxAllowance(tx, {
      userId: input.userId,
      email: address,
      providerId,
      payerId: linked?.payerId,
    });
    const id = crypto.randomUUID();
    await tx.insert(connection).values({
      id,
      userId: input.userId,
      email: address,
      name: input.name,
      picture: null,
      providerId,
      accessToken: HOSTED_TOKEN_MARKER,
      refreshToken: HOSTED_TOKEN_MARKER,
      scope: providerId,
      // Never expires: there is no token to refresh.
      expiresAt: new Date('9999-12-31T00:00:00Z'),
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(hostedMailbox).values({
      address,
      connectionId: id,
      domain: input.domain,
      status: input.status,
      ...linked,
      createdAt: now,
      updatedAt: now,
    });
    return { id, address };
  });
  // Two creates racing past the checks above: the address key refuses the second.
  return created.catch((error) => {
    if (isUniqueViolation(error)) throw new MailboxTakenError('addressTaken');
    throw error;
  });
};

/** Postgres unique_violation, raised by the driver directly or wrapped as the cause. */
const isUniqueViolation = (error: unknown): boolean =>
  typeof error === 'object' &&
  error !== null &&
  (('code' in error && error.code === '23505') ||
    ('cause' in error && isUniqueViolation(error.cause)));

/**
 * Hosted mailboxes with one of `addresses` (lowercase), main or extra, each with the one it has, for delivery that skips the network; only
 * `providerId`'s when given (a provider filing its own inbound mail). A pending mailbox is on a
 * domain nobody has proven yet, so it never receives; a linked account's mail lives with its own
 * provider, so mail to it always goes over the network.
 */
export const findMailboxesByAddress = (db: DB, addresses: string[], providerId?: string) => {
  const receiving = and(
    ne(hostedMailbox.status, 'pending'),
    isNull(hostedMailbox.linkedAccount),
    providerId === undefined ? undefined : eq(connection.providerId, providerId),
    // A cached "no such address" would send a new one's mail back.
    uncached,
  );
  return unionAll(
    db
      .select({ address: hostedMailbox.address, connectionId: hostedMailbox.connectionId })
      .from(hostedMailbox)
      .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
      .where(and(inArray(hostedMailbox.address, addresses), receiving)),
    db
      .select({ address: hostedAddress.address, connectionId: hostedMailbox.connectionId })
      .from(hostedAddress)
      .innerJoin(hostedMailbox, eq(hostedMailbox.connectionId, hostedAddress.connectionId))
      .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
      .where(
        and(inArray(hostedAddress.address, addresses), isNull(hostedAddress.deletedAt), receiving),
      ),
  );
};

/** The mailbox that sent as `address`, also one it deleted since. */
export const findMailboxByAddress = async (
  db: DB,
  address: string,
): Promise<{ connectionId: string } | undefined> => {
  const sender = address.toLowerCase();
  const main = await db.query.hostedMailbox.findFirst({
    columns: { connectionId: true },
    where: eq(hostedMailbox.address, sender),
  });
  if (main) return main;
  const [extra] = await db
    .select({ connectionId: hostedMailbox.connectionId })
    .from(hostedAddress)
    .innerJoin(hostedMailbox, eq(hostedMailbox.connectionId, hostedAddress.connectionId))
    .where(eq(hostedAddress.address, sender));
  return extra;
};

/** Driver settings for a connection, or null when it has no mailbox record. */
export const hostedSettingsFor = async (
  db: DB,
  conn: typeof connection.$inferSelect,
  hooks: HostedMailboxHooks,
): Promise<HostedMailboxSettings | null> => {
  const row = await db.query.hostedMailbox.findFirst({
    where: eq(hostedMailbox.connectionId, conn.id),
  });
  if (!row) return null;
  return {
    connectionId: conn.id,
    address: row.address,
    displayName: conn.name,
    ...hooks,
  };
};

/**
 * The mailbox's status now, or null when it has no mailbox record. Read FOR SHARE: inside a
 * transaction the row stays locked until it ends, so a suspension waits for that transaction.
 */
export const mailboxStatus = async (db: Pick<DB, 'select'>, connectionId: string) => {
  const [row] = await db
    .select({ status: hostedMailbox.status })
    .from(hostedMailbox)
    // Uncached: whether it can send is asked again right after that changed.
    .where(and(eq(hostedMailbox.connectionId, connectionId), uncached))
    .for('share');
  return row?.status ?? null;
};

/**
 * Moves a mailbox from `from` to `to` in one statement that only matches while it is still
 * `from` (and `when`, if given). Returns false, changing nothing, when it no longer was.
 */
export const transitionMailbox = async <From extends MailboxStatus>(
  db: Pick<DB, 'update'>,
  connectionId: string,
  from: From,
  to: MailboxTransition<From>,
  when?: SQL,
) => {
  // A `from` typed as the whole union lets any `to` compile, and a value read from the database
  // may be no status at all: this catches what the types can't.
  const allowed: readonly MailboxStatus[] | undefined = MAILBOX_TRANSITIONS[from];
  if (!allowed?.includes(to)) throw new Error(`A mailbox cannot go from ${from} to ${to}`);
  const rows = await db
    .update(hostedMailbox)
    .set({ status: to, updatedAt: new Date() })
    .where(and(eq(hostedMailbox.connectionId, connectionId), eq(hostedMailbox.status, from), when))
    .returning({ connectionId: hostedMailbox.connectionId });
  return rows.length > 0;
};

/** When a delivery problem is too old to count, and its event id is forgotten. */
const deliveryEventsSince = () => new Date(Date.now() - deliveryEventRetentionDays() * 86_400_000);

/**
 * Counts a delivery problem; suspends sending once the mailbox has too many recent ones. True when
 * this problem suspended it. An `eventId` already counted counts nothing.
 */
export const recordDeliveryProblem = async (
  db: DB,
  connectionId: string,
  code: string,
  eventId: string,
) => {
  await db
    .insert(hostedDeliveryEvent)
    .values({ eventId, connectionId, createdAt: new Date() })
    .onConflictDoNothing();
  // Also after a redelivery: the run that counted may have died before this step.
  const recent = db
    .select({ count: count() })
    .from(hostedDeliveryEvent)
    .where(
      and(
        eq(hostedDeliveryEvent.connectionId, connectionId),
        gte(hostedDeliveryEvent.createdAt, deliveryEventsSince()),
      ),
    );
  const suspended = await transitionMailbox(
    db,
    connectionId,
    'active',
    'suspended',
    sql`(${recent}) >= ${suspendAfterProblems()}`,
  );
  if (suspended) console.warn('[cloudflare-mail] sending suspended', { connectionId, code });
  return suspended;
};

/** Forgets counted delivery event ids older than the retention; run by the daily sweep. */
export const sweepDeliveryEvents = (db: Pick<DB, 'delete'>) =>
  db.delete(hostedDeliveryEvent).where(lt(hostedDeliveryEvent.createdAt, deliveryEventsSince()));

/**
 * Lets a suspended mailbox send again with a clean problem count. Returns false, changing
 * nothing, when the mailbox was not suspended (already reactivated, or never suspended).
 */
export const reactivateMailbox = (db: DB, connectionId: string) =>
  db.transaction(async (tx) => {
    if (!(await transitionMailbox(tx, connectionId, 'suspended', 'active'))) return false;
    // Kept without their mailbox: they count no more, and a redelivery is still known.
    await tx
      .update(hostedDeliveryEvent)
      .set({ connectionId: null })
      .where(eq(hostedDeliveryEvent.connectionId, connectionId));
    return true;
  });

/** Pending mailboxes on `domain`: `userId`'s own (`mine`), or everyone else's. */
export const pendingOn = (db: DB, domain: string, userId: string, mine: boolean) =>
  db
    .select({ id: connection.id })
    .from(hostedMailbox)
    .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
    .where(
      and(
        eq(hostedMailbox.domain, domain),
        eq(hostedMailbox.status, 'pending'),
        mine ? eq(connection.userId, userId) : ne(connection.userId, userId),
      ),
    );
