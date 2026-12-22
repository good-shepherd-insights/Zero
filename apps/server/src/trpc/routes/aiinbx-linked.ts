/** Linking a person's own Gmail or Outlook for outreach, on the plan that covers it. */
import {
  LINK_HOURS,
  LINKED,
  linkAccountSchema,
  linkBackfillDays,
  linkApps,
  linkedMailbox,
  startLink,
} from '../../lib/mail-providers/aiinbx-links';
import { linkedCover, planCatalog, postgresSendPool, receivedThisMonth } from '../../lib/usage';
import { connection, member, zitadelOrganization } from '../../db/schema';
import { linkingAddOns } from '../../lib/usage/add-ons';
import { ReasonError } from '../../lib/error-reasons';
import { privateProcedure, router } from '../trpc';
import { withDb } from '../../lib/server-utils';
import { personOf } from '../../lib/zitadel';
import { and, eq, ne } from 'drizzle-orm';
import type { DB } from '../../db';
import { env } from '../../env';
import { z } from 'zod';

/** The person's company, which pays, and whether they may buy for it (billing takes owners only). */
const payerOf = async (db: DB, userId: string) => {
  const person = await personOf(db, userId);
  const business =
    person &&
    (await db.query.zitadelOrganization.findFirst({
      where: eq(zitadelOrganization.zitadelOrgId, person.orgId),
    }));
  if (!business) throw new ReasonError('notInBusiness');
  return { id: business.organizationId, name: person.orgName, canBuy: person.role === 'owner' };
};

const limits = () => {
  const found = planCatalog.mailboxLimits(LINKED);
  if (!found) throw new Error(`send-plans.json has no mailboxLimits for ${LINKED}`);
  return found;
};

/** The caller's own linked account. */
const ownAccount = async (db: DB, userId: string, connectionId: string) => {
  const mailbox = await linkedMailbox(
    db,
    eq(connection.id, connectionId),
    eq(connection.userId, userId),
  );
  if (!mailbox) throw new ReasonError('mailboxNotFound');
  return mailbox;
};

export const aiInbxLinkedRouter = router({
  /** What linking an account costs and allows, and whether the company's plan covers it already. */
  offer: privateProcedure.query(({ ctx }) =>
    withDb(async (db) => {
      const payer = await payerOf(db, ctx.sessionUser.id);
      return {
        accounts: [...linkApps(env).keys()],
        business: payer.name,
        canBuy: payer.canBuy,
        /** Their account's deletion cancels the add-on, whoever's accounts it pays for. */
        onlyOwner:
          payer.canBuy &&
          !(await db.$count(
            member,
            and(
              eq(member.organizationId, payer.id),
              eq(member.role, 'owner'),
              ne(member.userId, ctx.sessionUser.id),
            ),
          )),
        limits: limits(),
        backfillDays: linkBackfillDays(),
        ...(await linkedCover(db, payer.id, LINKED)),
      };
    }),
  ),
  /** Where to sign in to the account; `connectionId` signs one linked before in again. */
  start: privateProcedure
    .input(z.object({ account: linkAccountSchema, connectionId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.sessionUser.id;
      const appId = linkApps(env).get(input.account);
      if (!appId || !env.AIINBX_API_KEY) throw new ReasonError('connectionUnavailable');
      const { payerId, linkedId, counted } = await withDb(async (db) => {
        const again = input.connectionId
          ? await ownAccount(db, userId, input.connectionId)
          : undefined;
        const payerId = again?.payerId ?? (await payerOf(db, userId)).id;
        const cover = await linkedCover(db, payerId, LINKED);
        // One still linked takes no new place.
        if (!cover.covered || (cover.full && !(again?.payerId && again.linkedId)))
          throw new ReasonError('mailboxLimit');
        if (again && (await receivedThisMonth(db, again.id)) > (limits().received ?? Infinity))
          throw new ReasonError('receivedLimit');
        return { payerId, linkedId: again?.linkedId ?? undefined, counted: !!again?.payerId };
      });
      const url = await startLink(env.AIINBX_API_KEY, {
        userId,
        payerId,
        linkedId,
        appId,
        account: input.account,
      });
      // One the business pays for already keeps the plan until it is removed, and then nobody waits
      // for this sign-in.
      if (!counted)
        await withDb((db) => linkingAddOns(db, { payerId, providerId: LINKED, hours: LINK_HOURS }));
      return { url };
    }),
  usage: privateProcedure
    .input(z.object({ connectionId: z.string() }))
    .query(async ({ ctx, input }) => {
      const mailbox = await withDb((db) => ownAccount(db, ctx.sessionUser.id, input.connectionId));
      const { payerId } = mailbox;
      const [sent, received, cover] = await Promise.all([
        postgresSendPool(withDb, { ...mailbox, providerId: LINKED }).usage(),
        withDb((db) => receivedThisMonth(db, mailbox.id)),
        payerId ? withDb((db) => linkedCover(db, payerId, LINKED)) : null,
      ]);
      return {
        ...sent,
        plan: cover?.addOn ?? sent.plan,
        account: mailbox.account,
        received,
        receivedLimit: limits().received,
        /** Paid for by a plan bought only for linked accounts, which goes with the last of them. */
        addOn: !!cover?.addOn,
      };
    }),
});
