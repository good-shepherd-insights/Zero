/**
 * Outreach sending for the active mailbox: the Sending folders, Settings › Sending and attachment
 * text. Each procedure runs only when the mailbox's provider declares that capability
 * (`capabilities.sending`); the provider does the work (MailManager.sending).
 */
import { RATE_LIMIT_SCOPES, type SendingCapabilities } from '../../lib/mail-providers/types';
import { getZeroAgent, withDb } from '../../lib/server-utils';
import { findMailProvider } from '../../lib/mail-providers';
import { hostedMailbox, member } from '../../db/schema';
import { activeDriverProcedure, router } from '../trpc';
import { ReasonError } from '../../lib/error-reasons';
import { memberBusiness } from '../../lib/teams';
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

const agentOf = (ctx: { activeConnection: { id: string } }) =>
  getZeroAgent(ctx.activeConnection.id);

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
  scheduled: capable((s) => s.schedule).query(async ({ ctx }) =>
    (await agentOf(ctx)).outreach('scheduled').catch(refusal),
  ),
  reschedule: capable((s) => s.schedule)
    .input(z.object({ id: z.string(), at: z.string().datetime({ offset: true }) }))
    .mutation(async ({ ctx, input }) =>
      (await agentOf(ctx)).outreach('reschedule', input.id, input.at).catch(refusal),
    ),
  cancel: capable((s) => s.schedule)
    .input(z.object({ id: z.string() }))
    .mutation(async ({ ctx, input }) =>
      (await agentOf(ctx)).outreach('cancel', input.id).catch(refusal),
    ),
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
