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
import { getZeroAgent, getZeroDB, withDb } from '../../lib/server-utils';
import { findMailProvider } from '../../lib/mail-providers';
import type { ScheduledSend } from '../../lib/driver/types';
import { hostedMailbox, member } from '../../db/schema';
import { activeDriverProcedure, router } from '../trpc';
import { outboxConfig } from '../../lib/outbox-config';
import { ReasonError } from '../../lib/error-reasons';
import type { IOutgoingMessage } from '../../types';
import { memberBusiness } from '../../lib/teams';
import { logError } from '../../lib/log-error';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';

const minute = z.number().int().min(0).max(1440);

const ruleSchema = z.discriminatedUnion('kind', [
  z.object({
    id: z.string().optional(),
    kind: z.literal('hours'),
    timezone: z.string().min(1).max(64),
    windows: z
      .array(
        z.object({
          days: z.array(z.number().int().min(0).max(6)).min(1).max(7),
          startMinute: minute,
          endMinute: minute,
        }),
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
    perSeconds: z.number().int().min(1).max(2_678_400),
  }),
]);

/** A procedure for mailboxes whose provider declares `need`; others get FORBIDDEN. */
const capable = (need: (sending: SendingCapabilities) => unknown) =>
  activeDriverProcedure.use(async ({ ctx, next }) => {
    const sending = findMailProvider(ctx.activeConnection.providerId)?.capabilities.sending;
    if (!sending || !need(sending)) throw new ReasonError('mailboxLacksFeature');
    return next({ ctx: { sending } });
  });

/** Whether the mailbox's provider keeps mail for later itself. */
const schedules = (ctx: { activeConnection: { providerId: string } }) =>
  !!findMailProvider(ctx.activeConnection.providerId)?.capabilities.sending?.schedule;

/** The provider's refusal (`… failed (403): detail`), shown as it gave it; anything else rethrown. */
const refusal = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  const match = /(?:failed|refused) \((\d{3})\): ([\s\S]*)$/.exec(message);
  if (match) {
    const status = Number(match[1]);
    throw new ReasonError('providerRefused', {
      code:
        status === 404
          ? 'NOT_FOUND'
          : status === 402 || status === 403
            ? 'FORBIDDEN'
            : 'BAD_REQUEST',
      detail: match[2]!,
      cause: error,
    });
  }
  if (/^Not this (mailbox|business)/.test(message))
    throw new ReasonError('notThisMailbox', { cause: error });
  if (/^Only owners and admins/.test(message))
    throw new ReasonError('ownersAndAdminsOnly', { cause: error });
  throw error;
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
 * reached nobody frees the draft; when that isn't known the claim stays until it runs out.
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
  let held = sendId ? await agent.outbox('asked', sendId) : null;
  if (!held) {
    notHeld(await mailbox.outbox('claimDraft', draftId, source.send));
    held = await send(source).catch(async (error: unknown) => {
      // A reason is a refusal: nobody got it. If letting go fails too, the claim runs out.
      if (error instanceof ReasonError)
        await mailbox.outbox('releaseDraft', draftId, source.send).catch(() => {});
      throw error;
    });
  }
  // One undone meanwhile freed its draft itself.
  if (held?.state !== 'failed' && held?.state !== 'drafting')
    await mailbox
      .deleteDraft(draftId, source.send)
      .catch((error: unknown) =>
        logError('sent draft cleanup', error, undefined, { level: 'warn' }),
      );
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

/**
 * Owners and admins of the business change its business-wide rules: the one that owns the
 * mailbox's domain, or that pays for a linked account.
 */
const managesBusiness = (ctx: {
  sessionUser: { id: string };
  activeConnection: { id: string; email: string };
}) =>
  withDb(async (db) => {
    const roles = ['owner', 'admin'];
    const userId = ctx.sessionUser.id;
    const [paying] = await db
      .select({ role: member.role })
      .from(hostedMailbox)
      .innerJoin(
        member,
        and(eq(member.organizationId, hostedMailbox.payerId), eq(member.userId, userId)),
      )
      .where(eq(hostedMailbox.connectionId, ctx.activeConnection.id));
    if (paying) return roles.includes(paying.role);
    return (
      (await memberBusiness(db, { userId, email: ctx.activeConnection.email, roles })).length > 0
    );
  });

export const sendingRouter = router({
  held: capable((s) => s.queue).query(async ({ ctx }) =>
    (await agentOf(ctx)).outreach('held').catch(refusal),
  ),
  sendNow: capable((s) => s.queue)
    .input(z.object({ ids: z.array(z.string()).min(1).max(500) }))
    .mutation(async ({ ctx, input }) =>
      (await agentOf(ctx)).outreach('sendNow', input.ids).catch(refusal),
    ),
  /** Mail set for later: what the provider schedules, and what the mailbox's outbox holds. */
  scheduled: activeDriverProcedure.query(async ({ ctx }): Promise<ScheduledSend[]> => {
    const agent = await outboxOf(ctx.activeConnection);
    const [held, provider] = await Promise.all([
      agent.outbox('scheduled'),
      schedules(ctx) ? agent.outreach('scheduled').catch(refusal) : [],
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
        return agent.outreach('reschedule', input.id, input.at).catch(refusal);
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
      await agent.outreach('cancel', input.id).catch(refusal);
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
    (await agentOf(ctx)).outreach('rules').catch(refusal),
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
        .catch(refusal);
    }),
  deleteRule: capable((s) => s.sendingHours || s.rateLimits)
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) =>
      (await agentOf(ctx))
        .outreach('deleteRule', input.id, await managesBusiness(ctx))
        .catch(refusal),
    ),
  optOuts: capable((s) => s.suppressions).query(async ({ ctx }) =>
    (await agentOf(ctx)).outreach('optOuts').catch(refusal),
  ),
  attachmentText: capable((s) => s.attachmentText)
    .input(z.object({ messageId: z.string(), attachmentId: z.string() }))
    .query(async ({ ctx, input }) =>
      (await agentOf(ctx))
        .outreach('attachmentText', input.messageId, input.attachmentId)
        .catch(refusal),
    ),
});
