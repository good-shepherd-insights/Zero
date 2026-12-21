import {
  AIWritingAssistantEmail,
  AutoLabelingEmail,
  CategoriesEmail,
  Mail0ProEmail,
  ShortcutsEmail,
  SuperSearchEmail,
  WelcomeEmail,
} from './react-emails/email-sequences';
import {
  type Account,
  betterAuth,
  type BetterAuthOptions,
  type GenericEndpointContext,
} from 'better-auth';
import {
  isZitadelCallback,
  signInBusiness,
  ZITADEL,
  zitadelConfig,
  zitadelSignIn,
} from './zitadel';
import { getBrowserTimezone, isValidTimezone } from './timezones';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { mailProvider, unrouteMailbox } from './mail-providers';
import { handOverMailboxes, mailboxHeirs } from './teams/leave';
import { phoneNumber, jwt, bearer } from 'better-auth/plugins';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { decryptOAuthToken } from 'better-auth/oauth2';
import { clearChatArchive } from './chat-attachments';
import { getSocialProviders } from './auth-providers';
import { getAuthRecoveryURL } from './auth-recovery';
import { tokenAuth } from './mail-providers/types';
import { removeMailboxes } from './remove-mailbox';
import { getZeroDB, withDb } from './server-utils';
import { redis, resend, twilio } from './services';
import { getContext } from 'hono/context-storage';
import { teamsGuard, teamsPlugin } from './teams';
import type { CreateEmailOptions } from 'resend';
import { defaultUserSettings } from './schemas';
import type { HonoContext } from '../ctx';
import { billing } from './billing';
import { createDb } from '../db';
import { brand } from './brand';
import { Effect } from 'effect';
import { env } from '../env';

const accountMailFrom = `${brand.name} <${brand.mailFrom}>`;

const scheduleCampaign = (userInfo: { address: string; name: string }) =>
  Effect.gen(function* () {
    const name = userInfo.name || 'there';
    const resendService = resend();

    const sendEmail = (
      subject: string,
      react: ReturnType<typeof WelcomeEmail>,
      scheduledAt?: string,
    ) =>
      Effect.promise(() =>
        resendService.emails
          .send({
            from: accountMailFrom,
            to: userInfo.address,
            subject,
            react: react as unknown as CreateEmailOptions['react'],
            ...(scheduledAt && { scheduledAt }),
          })
          .then(() => void 0),
      );

    const emails = [
      {
        subject: `Welcome to ${brand.name}`,
        react: WelcomeEmail({ name }),
        scheduledAt: undefined,
      },
      {
        subject: 'Mail0 Pro is here 🚀💼',
        react: Mail0ProEmail({ name }),
        scheduledAt: 'in 1 day',
      },
      {
        subject: 'Auto-labeling is here 🎉📥',
        react: AutoLabelingEmail({ name }),
        scheduledAt: 'in 2 days',
      },
      {
        subject: 'AI Writing Assistant is here 🤖💬',
        react: AIWritingAssistantEmail({ name }),
        scheduledAt: 'in 3 days',
      },
      {
        subject: 'Shortcuts are here 🔧🚀',
        react: ShortcutsEmail({ name }),
        scheduledAt: 'in 4 days',
      },
      {
        subject: 'Categories are here 📂🔍',
        react: CategoriesEmail({ name }),
        scheduledAt: 'in 5 days',
      },
      {
        subject: 'Super Search is here 🔍🚀',
        react: SuperSearchEmail({ name }),
        scheduledAt: 'in 6 days',
      },
    ];

    yield* Effect.all(
      emails.map((email) => sendEmail(email.subject, email.react, email.scheduledAt)),
      { concurrency: 'unbounded' },
    );
  });

const connectionHandlerHook = async (stored: Account, ctx: GenericEndpointContext | null) => {
  // The Zitadel sign-in is not a mail connection; mailboxes are added after sign-in.
  if (stored.providerId === ZITADEL) return;
  if (!ctx) throw new Error('A mailbox is linked only by a request');
  // Better Auth hands over the row as saved, its tokens encrypted (encryptOAuthTokens).
  const open = (token?: string | null) => token && decryptOAuthToken(token, ctx.context);
  const account = {
    ...stored,
    accessToken: await open(stored.accessToken),
    refreshToken: await open(stored.refreshToken),
  };
  if (!account.accessToken || !account.refreshToken) {
    console.error('Missing Access/Refresh Tokens', {
      accountId: account.id,
      providerId: account.providerId,
    });
    getContext<HonoContext>().set(
      'authRecoveryURL',
      getAuthRecoveryURL(env.VITE_PUBLIC_APP_URL, account),
    );
    throw new APIError('EXPECTATION_FAILED', { message: 'Missing Access/Refresh Tokens' });
  }

  const oauthDriver = mailProvider(account.providerId).oauthDriver;
  if (!oauthDriver) throw new APIError('BAD_REQUEST', { message: 'Not an OAuth mail provider' });
  const driver = oauthDriver({
    accessToken: account.accessToken,
    refreshToken: account.refreshToken,
    userId: account.userId,
    email: '',
  });

  const userInfo = await driver.getUserInfo().catch(() => {
    throw new APIError('UNAUTHORIZED', { message: 'Failed to get user info' });
  });

  if (!userInfo?.address) {
    console.error('Missing email in user info:', { userInfo });
    throw new APIError('BAD_REQUEST', { message: 'Missing "email" in user info' });
  }

  const updatingInfo = {
    name: userInfo.name || 'Unknown',
    picture: userInfo.photo || '',
    accessToken: account.accessToken,
    refreshToken: account.refreshToken,
    scope: driver.getScope(),
    expiresAt: new Date(Date.now() + (account.accessTokenExpiresAt?.getTime() || 3600000)),
  };

  const db = await getZeroDB(account.userId);
  const [result] = await db.createConnection(account.providerId, userInfo.address, updatingInfo);

  if (env.NODE_ENV === 'production' && brand.welcomeEmails) {
    await Effect.runPromise(
      scheduleCampaign({ address: userInfo.address, name: userInfo.name || 'there' }),
    ).catch((error) => {
      // Marketing email is optional; the saved connection and OAuth login must still succeed.
      console.error('Failed to schedule onboarding emails', error);
    });
  }

  if (env.GOOGLE_S_ACCOUNT && env.GOOGLE_S_ACCOUNT !== '{}') {
    await env.subscribe_queue.send({
      connectionId: result.id,
      providerId: account.providerId,
    });
  }
};

export const createAuth = () => {
  // Optional integrations: each plugin is on only when its service is configured.
  const twilioConfigured =
    !!env.TWILIO_ACCOUNT_SID && !!env.TWILIO_AUTH_TOKEN && !!env.TWILIO_PHONE_NUMBER;

  return betterAuth({
    plugins: [
      zitadelSignIn(zitadelConfig(env)),
      jwt(),
      bearer(),
      teamsPlugin(),
      ...(twilioConfigured
        ? [
            phoneNumber({
              sendOTP: async ({ code, phoneNumber }) => {
                await twilio()
                  .messages.send(
                    phoneNumber,
                    `Your verification code is: ${code}, do not share it with anyone.`,
                  )
                  .catch((error) => {
                    console.error('Failed to send OTP', error);
                    throw new APIError('INTERNAL_SERVER_ERROR', {
                      message: `Failed to send OTP, ${error.message}`,
                    });
                  });
              },
            }),
          ]
        : []),
    ],
    user: {
      deleteUser: {
        enabled: true,
        async sendDeleteAccountVerification(data) {
          const verificationUrl = data.url;

          await resend().emails.send({
            from: accountMailFrom,
            to: data.user.email,
            subject: `Delete your ${brand.name} account`,
            html: `
            <h2>Delete Your ${brand.name} Account</h2>
            <p>Click the link below to delete your account:</p>
            <a href="${verificationUrl}">${verificationUrl}</a>
          `,
          });
        },
        beforeDelete: async (user, request) => {
          if (!request) throw new APIError('BAD_REQUEST', { message: 'Request object is missing' });
          const db = await getZeroDB(user.id);
          // The business keeps its mailboxes; only what is left is deleted.
          await withDb(async (pg) => {
            for (const heir of await mailboxHeirs(pg, user.id)) await handOverMailboxes(pg, heir);
          });
          const connections = await db.findManyConnections();
          const context = getContext<HonoContext>();
          const autumn = context.var.autumn;
          const customer = autumn ? await autumn.customers.get(user.id) : null;
          if (customer?.data) {
            try {
              await Promise.all(
                customer.data.products.map(async (product) =>
                  autumn!.cancel({
                    customer_id: user.id,
                    product_id: product.id,
                  }),
                ),
              );
            } catch (error) {
              console.error('Failed to delete Autumn customer:', error);
            }
          }

          const revokedAccounts = (
            await Promise.allSettled(
              connections.map(async (connection) => {
                if (!connection.accessToken || !connection.refreshToken) return false;
                // Non-OAuth credentials are deleted with the connection row; nothing to revoke.
                const oauthDriver = mailProvider(connection.providerId).oauthDriver;
                if (!oauthDriver) return true;
                const auth = await tokenAuth(connection);
                return await oauthDriver(auth).revokeToken(auth.refreshToken);
              }),
            )
          ).map((result) => {
            if (result.status === 'fulfilled') {
              return result.value;
            }
            return false;
          });

          if (!revokedAccounts.every((value) => !!value)) {
            console.log('Failed to revoke some accounts');
          }

          await clearChatArchive(user.id);
          await removeMailboxes(
            connections.map((connection) => connection.id),
            () => db.deleteUser(),
          );
          // unrouteMailbox logs and swallows its own failures, so routing never blocks a delete.
          await Promise.all(connections.map(unrouteMailbox));
        },
      },
    },
    databaseHooks: {
      // Zitadel is the only way in: a session made anywhere else (e.g. linking Gmail) is refused,
      // and each sign-in re-reads the business and role from the verified ID token.
      session: {
        create: {
          before: async (session, ctx) => {
            if (!isZitadelCallback(ctx)) throw new APIError('FORBIDDEN');
            const linkBilling = env.BILLING_PROVIDER
              ? (idToken: string) => billing(env).link(idToken)
              : undefined;
            const business = await withDb((db) =>
              signInBusiness(db, session.userId, brand.name, linkBilling),
            );
            return { data: { ...session, activeOrganizationId: business } };
          },
        },
      },
      account: {
        create: {
          after: connectionHandlerHook,
        },
        update: {
          after: connectionHandlerHook,
        },
      },
    },
    hooks: {
      before: teamsGuard,
      after: createAuthMiddleware(async (ctx) => {
        // A new session (only the Zitadel callback makes one): first-time settings for its user.
        const newSession = ctx.context.newSession;
        if (newSession) {
          // Check if user already has settings
          const db = await getZeroDB(newSession.user.id);
          const existingSettings = await db.findUserSettings();

          if (!existingSettings) {
            // get timezone from vercel's header
            const headerTimezone = ctx.headers?.get('x-vercel-ip-timezone');
            // validate timezone from header or fallback to browser timezone
            const timezone =
              headerTimezone && isValidTimezone(headerTimezone)
                ? headerTimezone
                : getBrowserTimezone();
            // write default settings against the user
            await db.insertUserSettings({
              ...defaultUserSettings,
              timezone,
            });
          }
        }
      }),
    },
    ...createAuthConfig(),
  });
};

// Upstash parses JSON values; Better Auth stores and reads strings.
const asText = (value: unknown) =>
  typeof value === 'string' ? value : value ? JSON.stringify(value) : null;

const createAuthConfig = () => {
  const cache = env.REDIS_URL ? redis() : null;
  const { db } = createDb(env.HYPERDRIVE.connectionString);
  return {
    database: drizzleAdapter(db, { provider: 'pg' }),
    // Without Redis, sessions live in Postgres only.
    secondaryStorage: !cache
      ? undefined
      : {
          get: async (key: string) => asText(await cache.get(key)),
          getAndDelete: async (key: string) => asText(await cache.getdel(key)),
          // Created with its ttl only when absent, so a counter never outlives its window.
          increment: async (key: string, ttl: number) => {
            await cache.set(key, 0, { nx: true, ex: ttl });
            return cache.incr(key);
          },
          set: async (key: string, value: string, ttl?: number) => {
            if (ttl) await cache.set(key, value, { ex: ttl });
            else await cache.set(key, value);
          },
          delete: async (key: string) => {
            await cache.del(key);
          },
        },
    advanced: {
      ipAddress: {
        disableIpTracking: true,
      },
      cookiePrefix: env.NODE_ENV === 'development' ? 'better-auth-dev' : 'better-auth',
      crossSubDomainCookies: {
        enabled: true,
        domain: env.COOKIE_DOMAIN,
      },
    },
    baseURL: env.VITE_PUBLIC_BACKEND_URL,
    secret: env.BETTER_AUTH_SECRET,
    // Each env's own app URL (wrangler.jsonc vars); local's is http://localhost:3000.
    trustedOrigins: [env.VITE_PUBLIC_APP_URL],
    // Each sign-in re-checks the Zitadel role; the cookie cache never outlives the session.
    session: (({ sessionSeconds }) => ({
      expiresIn: sessionSeconds,
      disableSessionRefresh: true,
      cookieCache: { enabled: true, maxAge: sessionSeconds },
    }))(zitadelConfig(env)),
    socialProviders: getSocialProviders(env as unknown as Record<string, string>),
    account: {
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        allowDifferentEmails: true,
        trustedProviders: ['google', 'microsoft'],
      },
    },
    onAPIError: {
      onError: (error) => {
        console.error('API Error', error);
      },
      errorURL: `${env.VITE_PUBLIC_APP_URL}/login`,
      throw: true,
    },
  } satisfies BetterAuthOptions;
};

export const createSimpleAuth = () => {
  return betterAuth(createAuthConfig());
};

export type Auth = ReturnType<typeof createAuth>;
export type SimpleAuth = ReturnType<typeof createSimpleAuth>;
