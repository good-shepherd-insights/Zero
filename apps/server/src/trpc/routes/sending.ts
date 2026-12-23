/**
 * Outreach sending for the active mailbox: the Sending folders, Settings › Sending and attachment
 * text. Each procedure runs only when the mailbox's provider declares that capability
 * (`capabilities.sending`); the provider does the work (MailManager.sending).
 */
import {
  RATE_LIMIT_SCOPES,
  type Connection,
  type SendingCapabilities,
} from '../../lib/mail-providers/types';
import { notHeld, type Canceled, type DraftSource, type HeldEmail } from '../../lib/outbox';
import { optedOutOf, optOutAddress, optOutsOf } from '../../lib/outreach/opt-outs';
import { activeConnectionProcedure, activeDriverProcedure, router } from '../trpc';
import { getZeroAgent, getZeroDB, withFreshDb } from '../../lib/server-utils';
import type { OutreachAnswer, ScheduledSend } from '../../lib/driver/types';
import { isReasonError, ReasonError } from '../../lib/error-reasons';
import { LONGEST_PERIOD_SECONDS } from '../../lib/outreach/pace';
import { copyOptOuts } from '../../lib/outreach/copy-opt-outs';
import { capabilitiesOf } from '../../lib/outreach/connected';
import { sendingBusiness } from '../../lib/outreach/business';
import { findMailProvider } from '../../lib/mail-providers';
import { outboxConfig } from '../../lib/outbox-config';
import { member, organization } from '../../db/schema';
import type { IOutgoingMessage } from '../../types';
import { mailTypeOf } from '../../lib/mail-types';
import { logError } from '../../lib/log-error';
import { MANAGERS } from '../../lib/teams';
import { and, eq } from 'drizzle-orm';
import type { DB } from '../../db';
import { z } from 'zod';

const minute = z.number().int().min(0).max(1440);

const isTimezone = (timeZone: string) => {
  try {
    return !!new Intl.DateTimeFormat('en-US', { timeZone });
  } catch {
    return false;
  }
};

const ruleSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string().optional(),
    kind: z.literal('hours'),
    timezone: z.string().max(64).refine(isTimezone),
    windows: z
      .array(
        z
          .object({
            days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
            startMinute: minute,
            endMinute: minute,
          })
          .refine((w) => w.endMinute > w.startMinute),
      )
      .min(1)
      .max(14),
    jitterMinutes: z.number().int().min(0).max(60),
  }),
  z.object({
    id: z.string().optional(),
    kind: z.literal('limit'),
    scope: z.enum(RATE_LIMIT_SCOPES),
    amount: z.number().int().min(1).max(1_000_000),
    perSeconds: z.number().int().min(1).max(LONGEST_PERIOD_SECONDS),
  }),
]);

/** A procedure for mailboxes whose provider declares `need`; others get FORBIDDEN. */
const capable = (need: (sending: SendingCapabilities) => unknown) =>
  activeDriverProcedure.use(async ({ ctx, next }) => {
    const sending = capabilitiesOf(ctx.activeConnection)?.sending;
    if (!sending || !need(sending)) throw new ReasonError('mailboxLacksFeature');
    return next({ ctx: { sending } });
  });

/** Whether the mailbox's provider keeps mail for later itself. */
const schedules = (ctx: { activeConnection: { providerId: string } }) =>
  !!findMailProvider(ctx.activeConnection.providerId)?.capabilities.sending?.schedule;

/** The provider's answer; a refusal becomes the reason the app shows, its own words only logged. */
const answered = <T>(answer: OutreachAnswer<T>) => {
  if ('done' in answer) return answer.done;
  throw new ReasonError(answer.refused, { cause: new Error(answer.message) });
};

type Mailbox = Awaited<ReturnType<typeof getZeroAgent>>;

/** The person's mailbox `connectionId`, or the active one when left out. */
export const ownMailbox = async (
  ctx: { sessionUser: { id: string }; activeConnection: Connection },
  connectionId?: string,
) => {
  if (!connectionId || connectionId === ctx.activeConnection.id) return ctx.activeConnection;
  const mailbox = await (await getZeroDB(ctx.sessionUser.id)).findUserConnection(connectionId);
  if (!mailbox) throw new ReasonError('mailboxNotFound');
  return mailbox;
};

/** An email of the outbox, in the mailbox it was sent from. */
const heldEmail = z.object({ id: z.string(), connectionId: z.string().optional() });

/** Refuses a send time in the past, or further ahead than the mailbox can hold mail. */
export const checkSendTime = (providerId: string, at: string) => {
  const days =
    findMailProvider(providerId)?.capabilities.sending?.schedule?.maxDays ??
    outboxConfig.maxDaysAhead;
  const ahead = Date.parse(at) - Date.now();
  if (ahead <= 0) throw new ReasonError('scheduleInPast');
  if (ahead > days * 86_400_000) throw new ReasonError('scheduleOutOfRange', { params: { days } });
};

/** Refuses marketing email of a business without a postal address, while its writer is there. */
export const checkPostalAddress = async (mailbox: Connection) => {
  if (!mailTypeOf(mailbox).unsubscribeLink) return;
  const business = await withFreshDb((db) => sendingBusiness(db, mailbox));
  if (!business?.postalAddress) throw new ReasonError('noPostalAddress');
};

/** Puts mail in the mailbox's outbox, until its `scheduledAt` or for the person's undo time. */
export const holdMail = async (
  agent: Mailbox,
  mail: IOutgoingMessage,
  from: { draftId?: string; source?: DraftSource; sendId?: string },
) => {
  const held = await agent.outbox('hold', {
    mail,
    ...from,
    at: mail.scheduledAt ? Date.parse(mail.scheduledAt) : undefined,
  });
  if (!('refused' in held)) return held;
  if (held.refused === 'full') throw scheduledFull();
  if (held.refused === 'tooMany') throw new ReasonError('rateLimited');
  if (held.refused === 'tooLarge') throw new ReasonError('outboxTooLarge');
  throw new ReasonError(held.refused);
};

/**
 * Sends an email from `agent`, written as a draft in the person's mailbox `home`. The draft is
 * claimed there first, so it goes out once, and deleted once the email is on its way. One that
 * reached nobody frees the draft; when that isn't known the claim stays until it runs out. One that
 * reached only some left a new draft for the others, which replaces this one.
 */
export const sendFromElsewhere = async (
  agent: Mailbox,
  home: { mailboxId: string; draftId: string },
  sendId: string | undefined,
  send: (source: DraftSource) => Promise<HeldEmail | null>,
) => {
  const source = { ...home, send: sendId ?? crypto.randomUUID() };
  const { draftId } = source;
  const mailbox = await getZeroAgent(source.mailboxId);
  const dropDraft = () =>
    mailbox
      .deleteDraft(draftId, source.send)
      .catch((error: unknown) =>
        logError('sent draft cleanup', error, undefined, { level: 'warn' }),
      );
  let held = sendId ? await agent.outbox('asked', sendId) : null;
  if (!held) {
    notHeld(await mailbox.outbox('claimDraft', draftId, source.send));
    held = await send(source).catch(async (error: unknown) => {
      if (isReasonError(error) && error.params && 'draftId' in error.params && error.params.draftId)
        await dropDraft();
      // Any other reason frees it. If letting go fails too, the claim runs out.
      else if (error instanceof ReasonError)
        await mailbox.outbox('releaseDraft', draftId, source.send).catch(() => {});
      throw error;
    });
  }
  // One undone meanwhile freed its draft itself.
  if (held?.state !== 'failed' && held?.state !== 'drafting') await dropDraft();
  return held;
};

const scheduledFull = () =>
  new ReasonError('outboxFull', { params: { max: outboxConfig.maxScheduled } });

/** Sends an email of the outbox at `at`, or now; throws why it can't. */
const resend = async (agent: Mailbox, id: string, at?: number) => {
  const refused = await agent.outbox('reschedule', id, at);
  if (refused) throw refused === 'full' ? scheduledFull() : new ReasonError(refused);
};

/** Refuses what this mailbox's outbox does not offer (`capabilities.holds`). */
export const checkHolds = (providerId: string, kind: 'undo' | 'later') => {
  if (!findMailProvider(providerId)?.capabilities.holds.includes(kind))
    throw new ReasonError('mailboxLacksFeature');
};

const agentOf = (ctx: { activeConnection: { id: string } }) =>
  getZeroAgent(ctx.activeConnection.id);
/** For its outbox, which signs in only when it must: mail waits in a disconnected mailbox too. */
const outboxOf = (mailbox: { id: string }) => getZeroAgent(mailbox.id, { initializeAuth: false });

type Opened = { sessionUser: { id: string }; activeConnection: Connection };

/** The business the open mailbox sends for, and whether the person may change it: owners and admins. */
const businessFor = async (db: DB, { sessionUser, activeConnection }: Opened) => {
  const business = await sendingBusiness(db, activeConnection);
  const me =
    business &&
    (await db.query.member.findFirst({
      columns: { role: true },
      where: and(eq(member.organizationId, business.id), eq(member.userId, sessionUser.id)),
    }));
  return me ? { ...business, canEdit: MANAGERS.includes(me.role) } : null;
};

/** `businessFor` a mailbox that sends marketing email; null for any other. */
const marketingFor = async (db: DB, ctx: Opened) =>
  mailTypeOf(ctx.activeConnection).unsubscribeLink ? businessFor(db, ctx) : null;

const managesBusiness = (ctx: Opened) =>
  withFreshDb(async (db) => !!(await businessFor(db, ctx))?.canEdit);

export const sendingRouter = router({
  held: capable((s) => s.queue).query(async ({ ctx }) =>
    (await agentOf(ctx)).outreach('held').then(answered),
  ),
  sendNow: capable((s) => s.queue)
    .input(z.object({ ids: z.array(z.string()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) =>
      (await agentOf(ctx)).outreach('sendNow', input.ids).then(answered),
    ),
  /** Mail set for later: what the provider schedules, and what the mailbox's outbox holds. */
  scheduled: activeDriverProcedure.query(async ({ ctx }): Promise<ScheduledSend[]> => {
    const agent = await outboxOf(ctx.activeConnection);
    const [held, provider] = await Promise.all([
      agent.outbox('scheduled'),
      schedules(ctx) ? agent.outreach('scheduled').then(answered) : [],
    ]);
    return [...held, ...provider];
  }),
  /** Sends an email of the outbox now: before its time, or again after it failed. */
  sendScheduled: activeDriverProcedure.input(heldEmail).mutation(async ({ ctx, input }) => {
    const agent = await outboxOf(await ownMailbox(ctx, input.connectionId));
    await resend(agent, input.id);
    return agent.outbox('status', input.id);
  }),
  reschedule: activeDriverProcedure
    .input(z.object({ id: z.string(), at: z.string().datetime({ offset: true }) }))
    .mutation(async ({ ctx, input }) => {
      const agent = await outboxOf(ctx.activeConnection);
      if (schedules(ctx) && !(await agent.outbox('has', input.id)))
        return agent.outreach('reschedule', input.id, input.at).then(answered);
      checkHolds(ctx.activeConnection.providerId, 'later');
      checkSendTime(ctx.activeConnection.providerId, input.at);
      await resend(agent, input.id, Date.parse(input.at));
    }),
  /**
   * Undo or cancel: `stopped` is false when the email had already left. The draft goes to the
   * mailbox that is open, unless the email's own has it; `draftMailbox` says which.
   */
  cancel: activeDriverProcedure
    .input(heldEmail)
    .mutation(async ({ ctx, input }): Promise<Required<Canceled>> => {
      const mailbox = await ownMailbox(ctx, input.connectionId);
      const agent = await outboxOf(mailbox);
      if (!schedules({ activeConnection: mailbox }) || (await agent.outbox('has', input.id))) {
        const open = ctx.activeConnection.id;
        const canceled = await agent.outbox(
          'cancel',
          input.id,
          mailbox.id === open ? undefined : open,
        );
        if (!canceled) throw new ReasonError('heldEmailNotFound');
        return { draftMailbox: mailbox.id, ...canceled };
      }
      await agent.outreach('cancel', input.id).then(answered);
      return { stopped: true, draftId: null, draftMailbox: mailbox.id };
    }),
  /** Sends still in their undo time, and all that need the person, for an app opened again. */
  recent: activeDriverProcedure
    .input(heldEmail.pick({ connectionId: true }).optional())
    .query(async ({ ctx, input }) =>
      (await outboxOf(await ownMailbox(ctx, input?.connectionId))).outbox('recent'),
    ),
  /** What became of one email of the outbox. */
  outcome: activeDriverProcedure.input(heldEmail).query(async ({ ctx, input }) => {
    const mailbox = await ownMailbox(ctx, input.connectionId);
    return (await outboxOf(mailbox)).outbox('status', input.id);
  }),
  rules: capable((s) => s.sendingHours || s.rateLimits).query(async ({ ctx }) =>
    (await agentOf(ctx)).outreach('rules').then(answered),
  ),
  saveRule: capable((s) => s.sendingHours || s.rateLimits)
    .input(ruleSchema)
    .mutation(async ({ ctx, input }) => {
      const { sending } = ctx;
      if (
        input.kind === 'hours'
          ? !sending.sendingHours
          : !sending.rateLimits?.scopes.includes(input.scope)
      )
        throw new ReasonError('ruleUnsupported');
      return (await agentOf(ctx))
        .outreach('saveRule', input, await managesBusiness(ctx))
        .then(answered);
    }),
  switchHours: capable((s) => s.sendingHours)
    .input(z.object({ id: z.string(), enabled: z.boolean() }))
    .mutation(async ({ ctx, input }) =>
      (await agentOf(ctx))
        .outreach('switchHours', input.id, input.enabled, await managesBusiness(ctx))
        .then(answered),
    ),
  deleteRule: capable((s) => s.sendingHours || s.rateLimits)
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) =>
      (await agentOf(ctx))
        .outreach('deleteRule', input.id, await managesBusiness(ctx))
        .then(answered),
    ),
  /** The postal address at the end of the business's marketing email; null where there is none. */
  postalAddress: activeConnectionProcedure.query(({ ctx }) =>
    withFreshDb(async (db) => {
      const business = await marketingFor(db, ctx);
      return business && { address: business.postalAddress, canEdit: business.canEdit };
    }),
  ),
  setPostalAddress: activeConnectionProcedure
    .input(z.object({ address: z.string().trim().min(1).max(200) }))
    .mutation(({ ctx, input }) =>
      withFreshDb(async (db) => {
        const business = await marketingFor(db, ctx);
        if (!business?.canEdit) throw new ReasonError('ownersAndAdminsOnly');
        await db
          .update(organization)
          .set({ postalAddress: input.address })
          .where(eq(organization.id, business.id));
      }),
    ),
  /** Which of these people opted out of the marketing email of the mailbox `connectionId`. */
  optedOut: activeConnectionProcedure
    .input(z.object({ connectionId: z.string(), emails: z.array(z.string()).min(1).max(1000) }))
    .query(async ({ ctx, input }) => {
      const mailbox = await ownMailbox(ctx, input.connectionId);
      if (!mailTypeOf(mailbox).unsubscribeLink) return [];
      return withFreshDb(async (db) => {
        const business = await sendingBusiness(db, mailbox);
        if (!business) return [];
        // Ours alone, for a hint: the send itself reads the provider's list first.
        const stopped = await optedOutOf(db, business.id, input.emails.map(optOutAddress));
        return input.emails.filter((email) => stopped.has(optOutAddress(email)));
      });
    }),
  /** Who the business may not send marketing email to; null where there is none. */
  optOuts: capable((s) => s.suppressions).query(({ ctx }) =>
    withFreshDb(async (db) => {
      const business = await marketingFor(db, ctx);
      if (!business) return null;
      // First, so none that only the provider has yet is missing.
      await copyOptOuts(db, business.id);
      return optOutsOf(db, business.id);
    }),
  ),
  attachmentText: capable((s) => s.attachmentText)
    .input(z.object({ messageId: z.string(), attachmentId: z.string() }))
    .query(async ({ ctx, input }) =>
      (await agentOf(ctx))
        .outreach('attachmentText', input.messageId, input.attachmentId)
        .then(answered),
    ),
});
