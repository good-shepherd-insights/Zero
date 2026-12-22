import type { ContactCalls, ContactCircle } from '../../lib/mail-contact-store';
import { businessProviders, findMailProvider } from '../../lib/mail-providers';
import { extraAddresses } from '../../lib/cloudflare-mail/extra-addresses';
import { getZeroAgent, withFreshDb } from '../../lib/server-utils';
import { senderNameOrNone } from '../../lib/mailbox-profile';
import { ReasonError } from '../../lib/error-reasons';
import { privateProcedure, router } from '../trpc';
import { colleaguesOf } from '../../lib/teams';
import { connection } from '../../db/schema';
import { and, eq } from 'drizzle-orm';
import type { DB } from '../../db';
import { z } from 'zod';

const email = z.string().trim().toLowerCase().email().max(254);
const query = z.string().max(200);

/**
 * One mailbox's contacts: a person's own mailboxes and their business ones never share them. Who
 * holds the mailbox, and who is in its business, is read fresh on every call.
 */
const mailboxProcedure = privateProcedure
  .input(z.object({ connectionId: z.string() }))
  .use(async ({ ctx, input, next }) => {
    const { mailbox, colleagues, extras } = await withFreshDb(async (db: DB) => {
      const mailbox = await db.query.connection.findFirst({
        columns: { id: true, email: true, userId: true, providerId: true },
        where: and(
          eq(connection.id, input.connectionId),
          eq(connection.userId, ctx.sessionUser.id),
        ),
      });
      if (!mailbox) throw new ReasonError('mailboxNotFound');
      return {
        mailbox,
        colleagues: await colleaguesOf(db, mailbox, businessProviders),
        extras: await extraAddresses(db, mailbox.id),
      };
    });
    const agent = await getZeroAgent(mailbox.id, { initializeAuth: false });
    const { email, providerId } = mailbox;
    const tagsFolders = !!findMailProvider(providerId)?.capabilities.tagsFolders;
    const contacts = <K extends keyof ContactCalls>(
      method: K,
      ...args: Parameters<ContactCalls[K]>
    ) => agent.contacts({ email, tagsFolders }, method, ...args);
    const circle: ContactCircle = {
      own: [email, ...extras.map((extra) => extra.email)],
      colleagues,
    };
    return next({ ctx: { ...ctx, contacts, circle } });
  });

/** A change to someone's entry, refused for a colleague: the business says who they are. */
const entryProcedure = mailboxProcedure.input(z.object({ email })).use(({ ctx, input, next }) => {
  if (ctx.circle.colleagues.some((colleague) => colleague.email === input.email))
    throw new ReasonError('contactIsColleague');
  return next();
});

export const contactsRouter = router({
  list: mailboxProcedure
    .input(
      z.object({
        query: query.optional(),
        hidden: z.boolean().optional(),
        cursor: z.number().int().min(0).nullish(),
      }),
    )
    .query(async ({ ctx, input: { query, hidden, cursor } }) => {
      const { answer, reading } = await ctx.contacts(
        'list',
        { query, hidden, offset: cursor ?? 0 },
        ctx.circle,
      );
      return { ...answer, reading };
    }),
  suggest: mailboxProcedure
    .input(z.object({ query: query.trim().min(1) }))
    .query(async ({ ctx, input }) => {
      const { answer, reading } = await ctx.contacts('suggest', input.query, ctx.circle);
      return { people: answer, reading };
    }),
  /** What people are called, for a list that has only their addresses. */
  names: mailboxProcedure
    .input(z.object({ emails: z.array(z.string().max(320).toLowerCase()).max(2000) }))
    .query(async ({ ctx, input }) => {
      const { answer } = await ctx.contacts('names', input.emails, ctx.circle);
      return answer;
    }),
  save: entryProcedure
    .input(z.object({ name: senderNameOrNone.optional() }))
    .mutation(
      async ({ ctx, input: { email, name } }) => void (await ctx.contacts('save', { email, name })),
    ),
  setHidden: mailboxProcedure
    .input(z.object({ email, hidden: z.boolean() }))
    .mutation(async ({ ctx, input: { email, hidden } }) => {
      const name = ctx.circle.colleagues.find((colleague) => colleague.email === email)?.name ?? '';
      await ctx.contacts('setHidden', { email, name }, hidden);
    }),
  setDeleted: entryProcedure
    .input(z.object({ deleted: z.boolean() }))
    .mutation(
      async ({ ctx, input }) => void (await ctx.contacts('setDeleted', input.email, input.deleted)),
    ),
});
