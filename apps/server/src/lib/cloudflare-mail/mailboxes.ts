/** Postgres access for Cloudflare-hosted mailboxes (tenant records). */
import { CLOUDFLARE_TOKEN_MARKER } from '../connection-status';
import { cloudflareMailbox, connection } from '../../db/schema';
import type { CloudflareMailboxSettings } from '../driver/cloudflare';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { assertMailboxAllowance } from '../usage';
import type { DB } from '../../db';

/** Delivery problems (bounces, complaints, suppressions) before sending is suspended. */
export const SUSPEND_AFTER_PROBLEMS = 5;

export class MailboxTakenError extends Error {}

export const createCloudflareMailbox = async (
  db: DB,
  input: {
    userId: string;
    address: string;
    domain: string;
    name: string | null;
    /** The hosted provider the mailbox sends and receives through. */
    providerId?: 'cloudflare' | 'aiinbx';
  },
) => {
  const providerId = input.providerId ?? 'cloudflare';
  const now = new Date();
  const address = input.address.toLowerCase();
  return db.transaction(async (tx) => {
    const taken = await tx.query.cloudflareMailbox.findFirst({
      where: eq(cloudflareMailbox.address, address),
    });
    if (taken) throw new MailboxTakenError('This address is already taken');
    const clash = await tx.query.connection.findFirst({
      where: and(eq(connection.userId, input.userId), eq(connection.email, address)),
    });
    if (clash) throw new MailboxTakenError('This address is already connected to your account');
    await assertMailboxAllowance(tx, { userId: input.userId, email: address, providerId });
    const id = crypto.randomUUID();
    await tx.insert(connection).values({
      id,
      userId: input.userId,
      email: address,
      name: input.name,
      picture: null,
      providerId,
      accessToken: CLOUDFLARE_TOKEN_MARKER,
      refreshToken: CLOUDFLARE_TOKEN_MARKER,
      scope: providerId,
      // Never expires: there is no token to refresh.
      expiresAt: new Date('9999-12-31T00:00:00Z'),
      createdAt: now,
      updatedAt: now,
    });
    await tx.insert(cloudflareMailbox).values({
      address,
      connectionId: id,
      domain: input.domain,
      createdAt: now,
      updatedAt: now,
    });
    return { id };
  });
};

/**
 * Hosted mailboxes among `addresses` (lowercase), for delivery that skips the network; only
 * `providerId`'s when given (a provider filing its own inbound mail).
 */
export const findMailboxesByAddress = (db: DB, addresses: string[], providerId?: string) =>
  db
    .select({ address: cloudflareMailbox.address, connectionId: cloudflareMailbox.connectionId })
    .from(cloudflareMailbox)
    .innerJoin(connection, eq(connection.id, cloudflareMailbox.connectionId))
    .where(
      and(
        inArray(cloudflareMailbox.address, addresses),
        providerId === undefined ? undefined : eq(connection.providerId, providerId),
      ),
    );

export const findMailboxByAddress = (db: DB, address: string) =>
  db.query.cloudflareMailbox.findFirst({
    where: eq(cloudflareMailbox.address, address.toLowerCase()),
  });

/** Driver settings for a connection, or null when it has no mailbox record. */
export const cloudflareSettingsFor = async (
  db: DB,
  conn: typeof connection.$inferSelect,
  hooks: Pick<CloudflareMailboxSettings, 'onDeliveryProblem' | 'deliverLocally' | 'sendPool'>,
): Promise<CloudflareMailboxSettings | null> => {
  const row = await db.query.cloudflareMailbox.findFirst({
    where: eq(cloudflareMailbox.connectionId, conn.id),
  });
  if (!row) return null;
  return {
    connectionId: conn.id,
    address: row.address,
    displayName: conn.name,
    status: row.status,
    ...hooks,
  };
};

/** Counts a delivery problem; suspends sending once the mailbox reaches the threshold. */
export const recordDeliveryProblem = async (db: DB, connectionId: string, code: string) => {
  const [row] = await db
    .update(cloudflareMailbox)
    .set({
      deliveryProblems: sql`${cloudflareMailbox.deliveryProblems} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(cloudflareMailbox.connectionId, connectionId))
    .returning({ problems: cloudflareMailbox.deliveryProblems });
  if (row && row.problems >= SUSPEND_AFTER_PROBLEMS) {
    await db
      .update(cloudflareMailbox)
      .set({ status: 'suspended', updatedAt: new Date() })
      .where(eq(cloudflareMailbox.connectionId, connectionId));
    console.warn('[cloudflare-mail] sending suspended', { connectionId, code });
  }
};
