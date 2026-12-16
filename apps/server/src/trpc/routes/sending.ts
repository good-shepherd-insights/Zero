/**
 * Outreach sending for the active mailbox: the Sending folders, Settings › Sending and attachment
 * text. Each procedure runs only when the mailbox's provider declares that capability
 * (`capabilities.sending`); the provider does the work (MailManager.sending).
 */
import type { SendingCapabilities } from '../../lib/mail-providers/types';
import { getZeroAgent, withDb } from '../../lib/server-utils';
import { member, organizationDomain } from '../../db/schema';
import { findMailProvider } from '../../lib/mail-providers';
import { activeDriverProcedure, router } from '../trpc';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';

const scopes = ['rule', 'from_address', 'from_domain', 'to_address', 'to_domain'] as const;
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
    scope: z.enum(scopes),
    amount: z.number().int().min(1).max(1_000_000),
    perSeconds: z.number().int().min(1).max(2_678_400),
  }),
]);

/** A procedure for mailboxes whose provider declares `need`; others get FORBIDDEN. */
const capable = (need: (sending: SendingCapabilities) => unknown) =>
  activeDriverProcedure.use(async ({ ctx, next }) => {
    const sending = findMailProvider(ctx.activeConnection.providerId)?.capabilities.sending;
    if (!sending || !need(sending))
      throw new TRPCError({ code: 'FORBIDDEN', message: 'This mailbox does not offer this' });
    return next({ ctx: { sending } });
  });

/** The provider's refusal (`… failed (403): detail`), shown as it gave it; anything else rethrown. */
const refusal = (error: unknown): never => {
  const message = error instanceof Error ? error.message : String(error);
  const match = /(?:failed|refused) \((\d{3})\): ([\s\S]*)$/.exec(message);
  if (match) {
    const status = Number(match[1]);
    throw new TRPCError({
      code:
        status === 404
          ? 'NOT_FOUND'
          : status === 402 || status === 403
            ? 'FORBIDDEN'
            : 'BAD_REQUEST',
      message: match[2]!,
      cause: error,
    });
  }
  if (/^Not this (mailbox|business)/.test(message))
    throw new TRPCError({ code: 'NOT_FOUND', message, cause: error });
  if (/^Only owners and admins/.test(message))
    throw new TRPCError({ code: 'FORBIDDEN', message, cause: error });
  throw error;
};

const agentOf = (ctx: { activeConnection: { id: string } }) =>
  getZeroAgent(ctx.activeConnection.id);

/** Owners and admins of the business that owns the mailbox's domain change its whole-business rules. */
const managesBusiness = (ctx: {
  sessionUser: { id: string };
  activeConnection: { email: string };
}) =>
  withDb((db) =>
    db
      .select({ id: member.id })
      .from(organizationDomain)
      .innerJoin(
        member,
        and(
          eq(member.organizationId, organizationDomain.organizationId),
          eq(member.userId, ctx.sessionUser.id),
          inArray(member.role, ['owner', 'admin']),
        ),
      )
      .where(
        eq(
          organizationDomain.domain,
          sql`lower(split_part(${ctx.activeConnection.email}, '@', 2))`,
        ),
      )
      .limit(1),
  ).then((rows) => rows.length > 0);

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
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'This mailbox does not offer this rule',
        });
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
