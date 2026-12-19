import {
  AIWritingAssistantEmail,
  AutoLabelingEmail,
  CategoriesEmail,
  Mail0ProEmail,
  ShortcutsEmail,
  SuperSearchEmail,
  WelcomeEmail,
} from './react-emails/email-sequences';
import { phoneNumber, jwt, bearer } from 'better-auth/plugins';
import { type Account, betterAuth, type BetterAuthOptions } from 'better-auth';
import { getBrowserTimezone, isValidTimezone } from './timezones';
import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { clearMailboxChatData } from './chat-attachments';
import { getSocialProviders } from './auth-providers';
import { getAuthRecoveryURL } from './auth-recovery';
import { redis, resend, twilio } from './services';
import { getContext } from 'hono/context-storage';
import type { CreateEmailOptions } from 'resend';
import { defaultUserSettings } from './schemas';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { getZeroDB } from './server-utils';
import { teamsGuard, teamsPlugin } from './teams';
import type { HonoContext } from '../ctx';
import { mailProvider } from './mail-providers';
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

const connectionHandlerHook = async (account: Account) => {
  // A password login is not a mail connection; mailboxes are added after sign-in.
  if (account.providerId === 'credential') return;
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
  const [result] = await db.createConnection(
    account.providerId,
    userInfo.address,
    updatingInfo,
  );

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
                const driver = oauthDriver({
                  accessToken: connection.accessToken,
                  refreshToken: connection.refreshToken,
                  userId: user.id,
                  email: connection.email,
                });
                const token = connection.refreshToken;
                return await driver.revokeToken(token || '');
              }),
            )
          ).map((result) => {
            if (result.status === 'fulfilled') {
              return result.value;
            }
            return false;
          });

          if (revokedAccounts.every((value) => !!value)) {
            console.log('Failed to revoke some accounts');
          }

          await db.deleteUser();
          await Promise.all(connections.map((connection) => clearMailboxChatData(connection.id)));
        },
      },
    },
    databaseHooks: {
      account: {
        create: {
          after: connectionHandlerHook,
        },
        update: {
          after: connectionHandlerHook,
        },
      },
    },
    emailAndPassword: {
      // Accounts for hosted mailboxes have no Google/Microsoft login to fall back on.
      enabled: env.EMAIL_PASSWORD_AUTH === 'true',
      // shortcut: verification mail goes through Resend; without it (dev) addresses are unverified.
      requireEmailVerification: !!env.RESEND_API_KEY,
      sendResetPassword: async ({ user, url }) => {
        await resend().emails.send({
          from: accountMailFrom,
          to: user.email,
          subject: 'Reset your password',
          html: `
            <h2>Reset Your Password</h2>
            <p>Click the link below to reset your password:</p>
            <a href="${url}">${url}</a>
            <p>If you didn't request this, you can safely ignore this email.</p>
          `,
        });
      },
    },
    emailVerification: {
      sendOnSignUp: false,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, token }) => {
        const verificationUrl = `${env.VITE_PUBLIC_APP_URL}/api/auth/verify-email?token=${token}&callbackURL=/settings/connections`;

        await resend().emails.send({
          from: accountMailFrom,
          to: user.email,
          subject: `Verify your ${brand.name} account`,
          html: `
            <h2>Verify Your ${brand.name} Account</h2>
            <p>Click the link below to verify your email:</p>
            <a href="${verificationUrl}">${verificationUrl}</a>
          `,
        });
      },
    },
    hooks: {
      before: teamsGuard,
      after: createAuthMiddleware(async (ctx) => {
        // all hooks that run on sign-up routes
        if (ctx.path.startsWith('/sign-up')) {
          // only true if this request is from a new user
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
        }
      }),
    },
    ...createAuthConfig(),
  });
};

// Upstash parses JSON values; Better Auth stores and reads strings.
const asText = (value: unknown) => (typeof value === 'string' ? value : value ? JSON.stringify(value) : null);

const createAuthConfig = () => {
  const cache = env.REDIS_URL ? redis() : null;
  const { db } = createDb(env.HYPERDRIVE.connectionString);
  return {
    database: drizzleAdapter(db, { provider: 'pg' }),
    // Without Redis, sessions live in Postgres only.
    secondaryStorage: !cache ? undefined : {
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
    trustedOrigins: [
      env.VITE_PUBLIC_APP_URL,
      'https://app.0.email',
      'https://sapi.0.email',
      'https://staging.0.email',
      'https://0.email',
      'http://localhost:3000',
    ],
    session: {
      cookieCache: {
        enabled: true,
        maxAge: 60 * 60 * 24 * 30, // 30 days
      },
      expiresIn: 60 * 60 * 24 * 30, // 30 days
      updateAge: 60 * 60 * 24 * 3, // 1 day (every 1 day the session expiration is updated)
    },
    socialProviders: getSocialProviders(env as unknown as Record<string, string>),
    account: {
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
