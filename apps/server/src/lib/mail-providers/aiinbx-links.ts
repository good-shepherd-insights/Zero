/**
 * A person's own Gmail or Outlook, linked through AI Inbx to send outreach. AI Inbx hosts the
 * sign-in and reports each link on the webhook AI Inbx mailboxes already use; the business whose
 * plan covers it pays (hosted_mailbox `payer_id`). Docs: https://docs.aiinbx.com/guides/mailboxes
 */
import {
  aiInbxAccountName,
  aiInbxMailboxes,
  aiInbxEmailToRaw,
  aiInbxLinkUrl,
  aiInbxSpace,
  aiInbxUnlink,
  fetchAiInbxEmail,
} from '../driver/aiinbx';
import {
  assertMailboxAllowance,
  countReceived,
  lockMailboxes,
  lockPayer,
  MailboxLimitError,
} from '../usage';
import { addOnsToEnd, clearAddOns, endAddOns, markAddOns } from '../usage/add-ons';
import { disconnectedTokens, HOSTED_TOKEN_MARKER } from '../connection-status';
import { openHostedMailbox } from '../cloudflare-mail/open-mailbox';
import { MailboxTakenError } from '../cloudflare-mail/mailboxes';
import { connection, hostedMailbox } from '../../db/schema';
import { and, eq, inArray, type SQL } from 'drizzle-orm';
import { domainList } from '../cloudflare-mail/domains';
import { getZeroAgent, withDb } from '../server-utils';
import type { MailProviderId } from './ids';
import { jwtVerify, SignJWT } from 'jose';
import type { ZeroEnv } from '../../env';
import { logError } from '../log-error';
import { envInt } from '../env-values';
import { personOf } from '../zitadel';
import type { DB } from '../../db';
import { env } from '../../env';
import { z } from 'zod';

declare module './types' {
  interface ProviderEnv {
    /**
     * The AI Inbx OAuth apps people link their accounts through, comma-separated
     * `<google|microsoft>:<app id>`. An account kind left out is not offered. Before emptying it,
     * check billing for companies still on the add-on: one bought and never used leaves no trace
     * here, so deleting its owner's account wouldn't ask billing, and it would go on renewing.
     */
    AIINBX_LINK_APPS?: string;
    /** Days of existing mail a newly linked account brings in, 0–90 (default 7). Each email costs. */
    AIINBX_LINK_BACKFILL_DAYS?: string;
  }
}

export const LINKED: MailProviderId = 'aiinbxLinked';

export const linkAccountSchema = z.enum(['google', 'microsoft']);
type LinkAccount = z.infer<typeof linkAccountSchema>;

/** The OAuth app of each account kind this deployment offers. */
export const linkApps = (env: Pick<ZeroEnv, 'AIINBX_LINK_APPS'>) =>
  new Map(
    (env.AIINBX_LINK_APPS ?? '').split(',').flatMap((entry): [LinkAccount, string][] => {
      const [kind, app] = entry.trim().split(':', 2);
      const account = linkAccountSchema.safeParse(kind);
      return account.success && app ? [[account.data, app]] : [];
    }),
  );

/** Whether this deployment offers linked accounts at all. */
export const linksOffered = (env: Pick<ZeroEnv, 'AIINBX_API_KEY' | 'AIINBX_LINK_APPS'>) =>
  !!env.AIINBX_API_KEY && linkApps(env).size > 0;

export const linkBackfillDays = () => envInt(env.AIINBX_LINK_BACKFILL_DAYS, 7, { min: 0, max: 90 });

const secret = () => new TextEncoder().encode(env.BETTER_AUTH_SECRET);
const AUDIENCE = 'aiinbx-link';
const connectedSchema = z.object({
  mailbox_id: z.string(),
  address: z.string(),
  provider: linkAccountSchema,
  metadata: z.record(z.string(), z.string()),
});
const claimsSchema = z.object({ userId: z.string(), payerId: z.string() });
/** How long a started link may finish in: past the day AI Inbx retries a webhook for. */
export const LINK_HOURS = 48;
/** How long an email may wait for its newly linked account's mailbox to open (AI Inbx retries). */
const FIRST_MAIL_WAIT_MS = 10 * 60_000;

/**
 * Where `userId` signs in to the account they are linking. Who asked travels signed: AI Inbx's
 * public connect link lets anyone set metadata, so only ours may open a mailbox.
 */
export const startLink = async (
  apiKey: string,
  input: z.infer<typeof claimsSchema> & { account: LinkAccount; appId: string; linkedId?: string },
) => {
  const { userId, payerId } = input;
  const claims = await new SignJWT({ userId, payerId })
    .setProtectedHeader({ alg: 'HS256' })
    .setAudience(AUDIENCE)
    .setExpirationTime(`${LINK_HOURS}h`)
    .sign(secret());
  return aiInbxLinkUrl(apiKey, {
    provider: input.account,
    app_id: input.appId,
    space_id: await aiInbxSpace(apiKey, payerId),
    return_to: `${env.VITE_PUBLIC_APP_URL}/settings/connections?linked=true`,
    metadata: { claims },
    backfill_days: linkBackfillDays(),
    mailbox_id: input.linkedId,
  });
};

/** The linked account matching `where`, with who pays for it. */
export const linkedMailbox = async (db: Pick<DB, 'select'>, ...where: SQL[]) => {
  const [row] = await db
    .select({
      id: connection.id,
      userId: connection.userId,
      email: connection.email,
      payerId: hostedMailbox.payerId,
      linkedId: hostedMailbox.linkedId,
      account: hostedMailbox.linkedAccount,
    })
    .from(hostedMailbox)
    .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
    .where(and(eq(connection.providerId, LINKED), ...where))
    .limit(1);
  // Every linked account has one; the check only narrows the type.
  return row?.account ? { ...row, account: row.account } : null;
};

/**
 * Marks the account as needing a new sign-in; `ended` when AI Inbx no longer holds it at all, which
 * may leave its plan paying for nothing: its owners are told, but only they can say it is over.
 * Nothing changes once the account has another link than `linkedId`, the one this is about.
 */
const disconnect = (db: DB, connectionId: string, linkedId: string | null, ended: boolean) =>
  db.transaction(async (tx) => {
    const payerId = ended && (await linkedMailbox(tx, eq(connection.id, connectionId)))?.payerId;
    if (payerId) {
      // Before the account changes, so a count that still finds it linked can't undo the mark.
      await lockPayer(tx, payerId);
      await lockMailboxes(tx, LINKED, `business:${payerId}`);
    }
    // Signing in again changes the connection first, so what is read after this lock stays.
    await tx
      .select({ id: connection.id })
      .from(connection)
      .where(eq(connection.id, connectionId))
      .for('update');
    const current = await linkedMailbox(tx, eq(connection.id, connectionId));
    if (!current || current.linkedId !== linkedId) return;
    await tx
      .update(connection)
      .set({ ...disconnectedTokens, updatedAt: new Date() })
      .where(eq(connection.id, connectionId));
    if (!ended) return;
    const [mailbox] = await tx
      .update(hostedMailbox)
      .set({ linkedId: null, updatedAt: new Date() })
      .where(eq(hostedMailbox.connectionId, connectionId))
      .returning({ payerId: hostedMailbox.payerId });
    if (mailbox?.payerId) await markAddOns(tx, { payerId: mailbox.payerId, providerId: LINKED });
  });

/** Who started a link, from the claims `startLink` signed; null for a link that isn't ours. */
const claimsOf = (metadata: Record<string, string>, options?: { currentDate: Date }) =>
  jwtVerify(metadata.claims ?? '', secret(), { audience: AUDIENCE, ...options })
    .then(({ payload }) => claimsSchema.parse(payload))
    .catch(() => null);

const apiKeyOf = () => {
  if (!env.AIINBX_API_KEY) throw new Error('AIINBX_API_KEY is not set');
  return env.AIINBX_API_KEY;
};

/**
 * Ends the link of a removed mailbox's address. Its row is gone, so the account is found at AI
 * Inbx by address, and only where this deployment signed its claims, however long ago.
 */
export const unlinkAddress = async (address: string) => {
  const apiKey = apiKeyOf();
  // shortcut: reads every linked account; store ended links to retry when there are thousands.
  for await (const mailbox of aiInbxMailboxes(apiKey))
    if (
      mailbox.address.toLowerCase() === address.toLowerCase() &&
      (await claimsOf(mailbox.metadata, { currentDate: new Date(0) }))
    )
      await aiInbxUnlink(apiKey, mailbox.id);
};

const endsAlone = (db: DB, userId: string) =>
  addOnsToEnd(db, { userId, providerId: LINKED, offered: linksOffered(env) });

/** Refuses to let `userId` delete their account while a plan only they could cancel can't be. */
export const assertCanLeave = async (userId: string) => {
  await withDb((db) => endsAlone(db, userId));
};

/**
 * Before linked accounts are deleted, and with them who pays and, when `leaving`'s own account goes,
 * the sign-in that may cancel. Notes the plans bought only for them, and returns what stops their
 * renewal once the accounts are gone. Refuses as assertCanLeave does.
 */
export const stopRenewal = (connectionIds: string[], leaving?: string) =>
  withDb(async (db) => {
    const ends: Parameters<typeof endAddOns>[1][] = leaving ? await endsAlone(db, leaving) : [];
    const payers = await db
      .selectDistinct({ userId: connection.userId, payerId: hostedMailbox.payerId })
      .from(hostedMailbox)
      .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
      .where(and(eq(connection.providerId, LINKED), inArray(connection.id, connectionIds)));
    for (const { userId, payerId } of payers) {
      if (!payerId || ends.some((end) => end.payerId === payerId)) continue;
      const end = { payerId, providerId: LINKED, person: await personOf(db, userId) };
      await markAddOns(db, end);
      ends.push(end);
    }
    return () =>
      withDb(async (db) => {
        let ended = true;
        for (const end of ends) ended = (await endAddOns(db, end)) && ended;
        return ended;
      });
  });

/**
 * Ends the links `organizationId` pays for `userId`, whom `removedBy` took out of it. They keep the
 * mail that came in, and may link the account again on another plan. The payer goes first: if AI
 * Inbx fails after it, the next email that comes in ends the link.
 */
export const memberLeft = async ({
  userId,
  organizationId: payerId,
  removedBy,
}: {
  userId: string;
  organizationId: string;
  removedBy: string;
}) => {
  const mine = and(eq(connection.userId, userId), eq(hostedMailbox.payerId, payerId))!;
  const next = () => withDb((db) => linkedMailbox(db, mine));
  let mailbox = await next();
  // With nothing linked, a plan just bought for an account still to come is left alone.
  if (!mailbox) return true;
  const paid = { payerId, providerId: LINKED };
  await withDb((db) => markAddOns(db, paid));
  for (; mailbox; mailbox = await next()) {
    const { id, linkedId } = mailbox;
    await withDb((db) =>
      db
        .update(hostedMailbox)
        .set({ payerId: null, updatedAt: new Date() })
        .where(eq(hostedMailbox.connectionId, id)),
    );
    try {
      if (linkedId) await aiInbxUnlink(apiKeyOf(), linkedId);
      await withDb((db) => disconnect(db, id, linkedId, true));
    } catch (error) {
      logError('aiinbx unlink of a member who left', error, undefined, { id });
    }
  }
  return withDb(async (db) => endAddOns(db, { ...paid, person: await personOf(db, removedBy) }));
};

/**
 * Links `linkedId` to the mailbox the account had here before; false if it had none. Refused once
 * they left the business that pays, or when one whose link ended finds no place on its plan.
 */
const relink = (
  { userId, email, payerId }: { userId: string; email: string; payerId: string },
  linkedId: string,
) =>
  withDb((db) =>
    db.transaction(async (tx) => {
      const own = [eq(connection.userId, userId), eq(connection.email, email)];
      const existing = await linkedMailbox(tx, ...own);
      if (!existing) return false;
      const payer = existing.payerId ?? payerId;
      await assertMailboxAllowance(tx, { userId, email, providerId: LINKED, payerId: payer });
      // The connection first, as when a link ends or a mailbox is deleted.
      const [kept] = await tx
        .update(connection)
        .set({
          accessToken: HOSTED_TOKEN_MARKER,
          refreshToken: HOSTED_TOKEN_MARKER,
          updatedAt: new Date(),
        })
        .where(eq(connection.id, existing.id))
        .returning({ id: connection.id });
      // Removed meanwhile: it is opened anew.
      if (!kept) return false;
      await tx
        .update(hostedMailbox)
        .set({ linkedId, payerId: payer, updatedAt: new Date() })
        .where(eq(hostedMailbox.connectionId, existing.id));
      await clearAddOns(tx, { payerId: payer, providerId: LINKED });
      return true;
    }),
  );

/** The person finished signing in: opens the account's mailbox, or brings back the one it had. */
const linked = async (
  apiKey: string,
  data: z.infer<typeof connectedSchema>,
  later: (work: Promise<unknown>) => void,
) => {
  const claims = await claimsOf(data.metadata);
  // Not started here (the public connect link, or another product): nothing of ours to open.
  if (!claims) return;
  const address = data.address.toLowerCase();
  const { userId, payerId } = claims;
  try {
    if (await relink({ userId, email: address, payerId }, data.mailbox_id)) return;
    await openHostedMailbox(withDb, env, {
      userId,
      address,
      domain: address.split('@')[1] ?? '',
      name: await aiInbxAccountName(apiKey, data.mailbox_id),
      providerId: LINKED,
      welcome: false,
      linked: { payerId, linkedId: data.mailbox_id, linkedAccount: data.provider },
      later,
    });
    await withDb((db) => clearAddOns(db, { payerId, providerId: LINKED }));
  } catch (error) {
    if (!(error instanceof MailboxTakenError || error instanceof MailboxLimitError)) throw error;
    logError('aiinbx link refused', error, undefined, { level: 'warn' });
    // No mailbox here may use it, so stop paying for its mail, unless another mailbox holds it.
    const holder = await withDb((db) =>
      linkedMailbox(db, eq(hostedMailbox.linkedId, data.mailbox_id)),
    );
    if (!holder) await aiInbxUnlink(apiKey, data.mailbox_id);
  }
};

/** Files an email a linked account received, and ends the link once it is past what is paid for. */
const received = async (
  apiKey: string,
  event: { id: string; created_at: Date; data: { mailbox_id: string; email_id: string } },
) => {
  const { mailbox_id: linkedId, email_id: emailId } = event.data;
  const mailbox = await withDb((db) => linkedMailbox(db, eq(hostedMailbox.linkedId, linkedId)));
  if (!mailbox) {
    // The first mail can arrive before its account's mailbox opens: AI Inbx retries, so wait a
    // while for it. Later on, the account was removed here.
    const waiting = Date.now() - event.created_at.getTime() < FIRST_MAIL_WAIT_MS;
    return new Response(null, { status: waiting ? 503 : 204 });
  }
  const email = await fetchAiInbxEmail(apiKey, emailId);
  // Mail the person sent from Gmail or Outlook itself is no new mail.
  if (email.from.address.toLowerCase() !== mailbox.email) {
    const raw = await aiInbxEmailToRaw(email, domainList(env.AIINBX_ATTACHMENT_HOSTS));
    await (await getZeroAgent(mailbox.id)).deliverMail(raw);
  }
  // Counted once filed, and once however often AI Inbx repeats the event.
  const counted = { ...mailbox, providerId: LINKED, eventId: event.id };
  if (!(await withDb((db) => countReceived(db, counted)))) {
    await aiInbxUnlink(apiKey, linkedId);
    await withDb((db) => disconnect(db, mailbox.id, linkedId, true));
    console.info('[aiinbx] link ended: received limit or plan', { connectionId: mailbox.id });
  }
  return new Response(null, { status: 204 });
};

const linkEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('mailbox.connected'),
    data: connectedSchema,
  }),
  z.object({
    type: z.enum(['mailbox.needs_reauth', 'mailbox.disconnected']),
    data: z.object({ mailbox_id: z.string() }),
  }),
  z.object({
    type: z.literal('email.received'),
    id: z.string(),
    created_at: z.coerce.date(),
    data: z.object({ mailbox_id: z.string(), email_id: z.string() }),
  }),
]);

/** Handles a verified webhook event about a linked account; null for any other event. */
export const linkEvent = async (
  apiKey: string,
  raw: unknown,
  later: (work: Promise<unknown>) => void,
): Promise<Response | null> => {
  const parsed = linkEventSchema.safeParse(raw);
  if (!parsed.success) return null;
  const event = parsed.data;
  if (event.type === 'email.received') return received(apiKey, event);
  if (event.type === 'mailbox.connected') await linked(apiKey, event.data, later);
  else {
    const ended = event.type === 'mailbox.disconnected';
    await withDb(async (db) => {
      const mailbox = await linkedMailbox(db, eq(hostedMailbox.linkedId, event.data.mailbox_id));
      if (mailbox) await disconnect(db, mailbox.id, mailbox.linkedId, ended);
    });
  }
  return new Response(null, { status: 204 });
};
