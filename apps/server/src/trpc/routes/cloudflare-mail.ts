/**
 * Signup for mailboxes hosted on Cloudflare: domain setup (through the pluggable
 * DomainSetupProvider) and mailbox creation on a live domain.
 */
import { createCloudflareMailbox, MailboxTakenError } from '../../lib/cloudflare-mail/mailboxes';
import { welcomeConfig, welcomeMessage } from '../../lib/cloudflare-mail/welcome';
import { domainSetup, normalizeDomain } from '../../lib/cloudflare-mail/domains';
import { authProviders, isProviderEnabled } from '../../lib/auth-providers';
import { getZeroAgent, getZeroDB } from '../../lib/server-utils';
import { privateProcedure, router } from '../trpc';
import { connection } from '../../db/schema';
import { TRPCError } from '@trpc/server';
import { createDb } from '../../db';
import { eq } from 'drizzle-orm';
import { env } from '../../env';
import { z } from 'zod';

const domainSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'Invalid domain');

const withDb = async <T>(fn: (db: ReturnType<typeof createDb>['db']) => Promise<T>) => {
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  try {
    return await fn(db);
  } finally {
    await conn.end();
  }
};

const visible = (
  status: Awaited<ReturnType<ReturnType<typeof domainSetup>['status']>>,
  userId: string,
) => {
  if (!status) return null;
  if (!status.shared && status.ownerId !== userId)
    throw new TRPCError({ code: 'FORBIDDEN', message: 'This domain belongs to another account' });
  return {
    domain: status.domain,
    state: status.state,
    records: status.records,
    shared: status.shared,
    setupUrl: status.setupUrl,
  };
};

export const cloudflareMailRouter = router({
  /** What the add-mailbox screen can offer: shared domains and enabled OAuth mailboxes. */
  options: privateProcedure.query(() => ({
    sharedDomains: (env.CLOUDFLARE_MAIL_SHARED_DOMAINS ?? '')
      .split(',')
      .map(normalizeDomain)
      .filter(Boolean),
    oauthProviders: authProviders(env as unknown as Record<string, string>)
      .filter((provider) => isProviderEnabled(provider, env as unknown as Record<string, string>))
      .map((provider) => provider.id),
  })),

  startDomain: privateProcedure
    .input(z.object({ domain: domainSchema }))
    .mutation(({ input, ctx }) =>
      withDb(async (db) =>
        visible(
          await domainSetup(db, env).start(input.domain, ctx.sessionUser.id),
          ctx.sessionUser.id,
        ),
      ),
    ),

  domainStatus: privateProcedure
    .input(z.object({ domain: domainSchema }))
    .query(({ input, ctx }) =>
      withDb(async (db) =>
        visible(await domainSetup(db, env).status(input.domain), ctx.sessionUser.id),
      ),
    ),

  createMailbox: privateProcedure
    .input(
      z.object({
        localPart: z
          .string()
          .trim()
          .toLowerCase()
          .regex(/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/, 'Invalid address'),
        domain: domainSchema,
        name: z.string().trim().max(200).optional(),
      }),
    )
    .mutation(async ({ input, ctx }) => {
      const userId = ctx.sessionUser.id;
      const { id } = await withDb(async (db) => {
        const status = visible(await domainSetup(db, env).status(input.domain), userId);
        if (status?.state !== 'live')
          throw new TRPCError({
            code: 'PRECONDITION_FAILED',
            message: 'This domain is not set up yet',
          });
        try {
          const address = `${input.localPart}@${status.domain}`;
          const created = await createCloudflareMailbox(db, {
            userId,
            address,
            domain: status.domain,
            name: input.name || null,
            dailySendLimit: Number(env.CLOUDFLARE_MAIL_DAILY_SEND_LIMIT) || 100,
          });
          try {
            await domainSetup(db, env).registerAddress(address);
          } catch (error) {
            // Without a route the mailbox could never receive mail: don't keep it.
            await db.delete(connection).where(eq(connection.id, created.id));
            throw error;
          }
          return created;
        } catch (error) {
          if (error instanceof MailboxTakenError)
            throw new TRPCError({ code: 'CONFLICT', message: error.message });
          throw error;
        }
      });
      const zdb = await getZeroDB(userId);
      const user = await zdb.findUser();
      if (!user?.defaultConnectionId) await zdb.updateUser({ defaultConnectionId: id });
      try {
        // Opens the mailbox once so its folders exist before the first message arrives.
        await (await getZeroAgent(id)).retryMailboxSync();
      } catch (error) {
        console.warn('[cloudflareMail.createMailbox] mailbox warm-up failed', String(error));
      }
      const address = `${input.localPart}@${normalizeDomain(input.domain)}`;
      const welcome = welcomeConfig(env);
      if (welcome) {
        try {
          const raw = welcomeMessage(welcome, { connectionId: id, address, name: input.name });
          await (await getZeroAgent(id)).deliverMail(raw);
        } catch (error) {
          // The mailbox works without it; don't fail creation over a greeting.
          console.warn('[cloudflareMail.createMailbox] welcome message failed', String(error));
        }
      }
      return { id, address };
    }),
});
