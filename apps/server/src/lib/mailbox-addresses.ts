/**
 * Extra addresses of a hosted mailbox, beside its main one: mail to them arrives there, and it can
 * send from them. Owners and admins of the business decide which there are; whoever holds the
 * mailbox picks the one new mail goes out from. They stay with the mailbox when it changes hands.
 *
 * Call everything here inside a transaction (`withFreshDb`): roles are read fresh, and the locks
 * hold until it commits.
 */
import {
  connection,
  hostedAddress,
  hostedMailbox,
  invitation,
  organization,
  organizationDomain,
  user,
} from '../db/schema';
import {
  deletedNow,
  extraAddresses,
  inUse,
  isExtraAddress,
  lockAddress,
} from './cloudflare-mail/extra-addresses';
import { findMailboxesByAddress } from './cloudflare-mail/mailboxes';
import { findMailProvider } from './mail-providers';
import { and, eq, gt, sql } from 'drizzle-orm';
import { ReasonError } from './error-reasons';
import { addressesAllowed } from './usage';
import { memberBusiness } from './teams';
import type { DB } from '../db';

/** The mailbox and who asks; both the holder and the business's owners and admins may look. */
export type Asked = { connectionId: string; viewerId: string };
type Address = Asked & { address: string };

const mailboxFor = async (db: DB, { connectionId, viewerId }: Asked, lock = false) => {
  const asked = db
    .select({
      id: connection.id,
      userId: connection.userId,
      email: connection.email,
      name: connection.name,
      providerId: connection.providerId,
    })
    .from(connection)
    .where(eq(connection.id, connectionId));
  const [mailbox] = await (lock ? asked.for('key share') : asked);
  if (!mailbox) throw new ReasonError('mailboxNotFound');
  const { email, userId } = mailbox;
  const provider = findMailProvider(mailbox.providerId);
  // Only a mailbox the business holds: a login a member typed on its domain is their own.
  const [business] = provider?.capabilities.heldByBusiness
    ? await memberBusiness(db, { userId, email })
    : [];
  const roles = ['owner', 'admin'];
  const canManage =
    !!business && (await memberBusiness(db, { userId: viewerId, email, roles })).length > 0;
  if (!canManage && userId !== viewerId) throw new ReasonError('mailboxNotFound');
  return { mailbox: { ...mailbox, providerId: provider?.id }, provider, business, canManage };
};

/** The mailbox for a change only owners and admins make; it stays until the change is done. */
const managedMailbox = async (db: DB, asked: Asked) => {
  const found = await mailboxFor(db, asked, true);
  if (!found.canManage) throw new ReasonError('notDomainMember');
  await lockAddresses(db, asked.connectionId);
  return found;
};

/** One change at a time to a mailbox's addresses, so two adds can't both take its last place. */
const lockAddresses = (db: DB, connectionId: string) =>
  db.execute(sql`select pg_advisory_xact_lock(hashtext(${`addresses:${connectionId}`}))`);

/** The domains of the mailbox's business that its provider takes extra addresses on. */
const openDomains = async (
  db: DB,
  { business, provider }: Pick<Awaited<ReturnType<typeof mailboxFor>>, 'business' | 'provider'>,
) => {
  if (!business || !provider?.takesAddresses) return [];
  const domains = await db
    .select({ domain: organizationDomain.domain })
    .from(organizationDomain)
    .where(
      and(
        eq(organizationDomain.organizationId, business.id),
        eq(organizationDomain.mailProvider, provider.id),
      ),
    )
    .orderBy(organizationDomain.domain);
  const open: string[] = [];
  for (const { domain } of domains)
    if (await provider.takesAddresses(db, domain)) open.push(domain);
  return open;
};

export const mailboxAddresses = async (db: DB, asked: Asked) => {
  const found = await mailboxFor(db, asked);
  const { email, name } = found.mailbox;
  const business =
    found.business &&
    (await db.query.organization.findFirst({
      columns: { name: true },
      where: eq(organization.id, found.business.id),
    }));
  return {
    main: { email, name },
    business: business?.name ?? '',
    extras: await extraAddresses(db, asked.connectionId),
    /** How many it may have, the main one included. */
    limit: await addressesAllowed(db, found.mailbox),
    /** Where new ones can be; none for a mailbox that can only have its main address. */
    domains: await openDomains(db, found),
    canManage: found.canManage,
  };
};

export const addAddress = async (db: DB, { name, ...input }: Address & { name: string }) => {
  const { address, connectionId } = input;
  const found = await managedMailbox(db, input);
  const domains = await openDomains(db, found);
  if (!domains.length) throw new ReasonError('oneAddressOnly');
  if (!domains.includes(address.split('@')[1] ?? '')) throw new ReasonError('domainNotBusiness');
  await lockAddress(db, address);
  if (await isTaken(db, address, connectionId)) {
    const mailbox = await mailboxWith(db, address, found.business?.id);
    throw mailbox
      ? new ReasonError('addressOnMailbox', { params: { address, mailbox } })
      : new ReasonError('addressTaken');
  }
  const extras = await extraAddresses(db, connectionId);
  if (extras.length + 1 >= (await addressesAllowed(db, found.mailbox)))
    throw new ReasonError('addressLimit');
  const added = {
    connectionId,
    name: name || null,
    isDefault: false,
    createdAt: new Date(),
    deletedAt: null,
  };
  // The row of one held for this mailbox, or whose hold is over, is used again.
  await db
    .insert(hostedAddress)
    .values({ address, ...added })
    .onConflictDoUpdate({ target: hostedAddress.address, set: added });
};

/** Whether `address` is a mailbox's, an extra one, someone's sign-in (their password mail would
 * arrive here), or promised to someone invited. */
const isTaken = async (db: DB, address: string, connectionId: string) => {
  if (await isExtraAddress(db, address, connectionId)) return true;
  const found = await Promise.all([
    db
      .select({ address: hostedMailbox.address })
      .from(hostedMailbox)
      .where(eq(hostedMailbox.address, address)),
    db.select({ id: user.id }).from(user).where(eq(user.email, address)),
    db
      .select({ id: invitation.id })
      .from(invitation)
      .where(
        and(
          eq(invitation.email, address),
          eq(invitation.status, 'pending'),
          gt(invitation.expiresAt, new Date()),
        ),
      ),
  ]);
  return found.some((rows) => rows.length > 0);
};

/** The main address of the business's own mailbox that `address` is on; another's stays unnamed. */
const mailboxWith = async (db: DB, address: string, organizationId?: string) => {
  const [on] = await findMailboxesByAddress(db, [address]);
  if (!on || !organizationId) return;
  const [mailbox] = await db
    .select({ userId: connection.userId, email: connection.email })
    .from(connection)
    .where(eq(connection.id, on.connectionId));
  if (mailbox && (await memberBusiness(db, { ...mailbox, organizationId })).length)
    return mailbox.email.toLowerCase();
};

const change = async (
  db: DB,
  { connectionId, address }: Address,
  set: Partial<typeof hostedAddress.$inferInsert>,
) => {
  const changed = await db
    .update(hostedAddress)
    .set(set)
    .where(and(inUse(connectionId), eq(hostedAddress.address, address)))
    .returning({ address: hostedAddress.address });
  if (!changed.length) throw new ReasonError('addressNotFound');
};

/** An empty name follows the mailbox's own. */
export const renameAddress = async (db: DB, { name, ...input }: Address & { name: string }) => {
  await managedMailbox(db, input);
  await change(db, input, { name: name || null });
};

/** Mail to it goes back to its sender from now on; mail that came stays. */
export const deleteAddress = async (db: DB, input: Address) => {
  await managedMailbox(db, input);
  await change(db, input, deletedNow());
};

/** The address new mail goes out from, the holder's to pick: the main one unless an extra one is. */
export const setDefaultAddress = async (db: DB, input: Address) => {
  const { mailbox } = await mailboxFor(db, input);
  if (mailbox.userId !== input.viewerId) throw new ReasonError('mailboxNotFound');
  await lockAddresses(db, input.connectionId);
  await db.update(hostedAddress).set({ isDefault: false }).where(inUse(input.connectionId));
  if (input.address !== mailbox.email.toLowerCase()) await change(db, input, { isDefault: true });
};
