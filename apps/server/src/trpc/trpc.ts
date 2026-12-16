import { env } from '../env';
import { getActiveConnection, getZeroDB } from '../lib/server-utils';
import { Ratelimit, type RatelimitConfig } from '@upstash/ratelimit';
import type { HonoContext, HonoVariables } from '../ctx';
import { withServerTiming } from '../lib/server-timing';
import { getConnInfo } from 'hono/cloudflare-workers';
import { assertAiEnabled } from '../lib/ai-access';
import { initTRPC, TRPCError } from '@trpc/server';

import { logError, requestIdOf } from '../lib/log-error';
import { redis } from '../lib/services';
import type { Context } from 'hono';
import superjson from 'superjson';

// What createContext (main.ts) passes; everything else is on c.var.
type TrpcContext = {
  c: Context<HonoContext>;
} & Pick<HonoVariables, 'sessionUser'>;

// isDev defaults to NODE_ENV !== 'production', which Workers don't set: it put stack traces in
// every error response. The full error is still logged by onError in main.ts.
const t = initTRPC.context<TrpcContext>().create({
  transformer: superjson,
  isDev: false,
  // An unexpected error's message can carry internals; the log has it, under requestId.
  errorFormatter: ({ shape, error, ctx }) => ({
    ...shape,
    message: error.code === 'INTERNAL_SERVER_ERROR' ? 'Something went wrong' : shape.message,
    data: { ...shape.data, requestId: requestIdOf(ctx?.c) },
  }),
});

export const router = t.router;
export const publicProcedure = t.procedure;

export const privateProcedure = publicProcedure.use(async ({ ctx, next }) => {
  if (!ctx.sessionUser) {
    throw new TRPCError({
      code: 'UNAUTHORIZED',
    });
  }

  return next({ ctx: { ...ctx, sessionUser: ctx.sessionUser } });
});

export const activeConnectionProcedure = privateProcedure.use(async ({ ctx, next }) => {
  try {
    const activeConnection = await withServerTiming(
      ctx.c,
      'active_connection',
      getActiveConnection,
    );
    return next({ ctx: { ...ctx, activeConnection } });
  } catch (err) {
    await ctx.c.var.auth.api.signOut({ headers: ctx.c.req.raw.headers });
    throw new TRPCError({
      code: 'BAD_REQUEST',
      message: 'Failed to get active connection',
      cause: err,
    });
  }
});

const permissionErrors = ['precondition check', 'insufficient permission', 'invalid credentials'];

export const activeDriverProcedure = activeConnectionProcedure.use(async ({ ctx, next }) => {
  const { activeConnection, sessionUser } = ctx;
  const res = await next({ ctx: { ...ctx } });

  if (!res.ok) {
    const errorMessage = res.error.message.toLowerCase();

    const isPermissionError = permissionErrors.some((errorType) =>
      errorMessage.includes(errorType),
    );

    if (isPermissionError) {
      throw new TRPCError({
        code: 'BAD_REQUEST',
        message: 'Required scopes missing',
        cause: res.error,
      });
    }

    // Handle token expiration/refresh issues
    if (errorMessage.includes('invalid_grant')) {
      // Remove the access token and refresh token
      const db = await getZeroDB(sessionUser.id);
      await db.updateConnection(activeConnection.id, {
        accessToken: null,
        refreshToken: null,
      });
      if (activeConnection.accessToken) {
        ctx.c.header(
          'X-Zero-Redirect',
          `/settings/connections?disconnectedConnectionId=${activeConnection.id}`,
        );
      }
      throw new TRPCError({
        code: 'UNAUTHORIZED',
        message: 'Connection expired. Please reconnect.',
        cause: res.error,
      });
    }
  }

  return res;
});

/** AI procedures: rejected with FORBIDDEN when the user has turned AI off. */
export const aiConnectionProcedure = activeConnectionProcedure.use(async ({ ctx, next }) => {
  await assertAiEnabled(ctx.sessionUser.id);
  return next();
});

export const aiDriverProcedure = activeDriverProcedure.use(async ({ ctx, next }) => {
  await assertAiEnabled(ctx.sessionUser.id);
  return next();
});

/**
 * Refuses a new mailbox unless the user's plan allows one more (billing's `connections`
 * feature). Without an answer from billing (not configured, or it failed) nothing is added.
 */
export const assertConnectionAllowed = async (ctx: {
  c: Context<HonoContext>;
  sessionUser: { id: string };
}) => {
  const unavailable = () =>
    new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Billing is unavailable; try again later' });
  const autumn = ctx.c.var.autumn;
  if (!autumn) throw unavailable();
  const check = await autumn
    .check({ customer_id: ctx.sessionUser.id, feature_id: 'connections' })
    .catch((error: unknown) => ({
      data: null,
      error: error instanceof Error ? error : new Error(String(error)),
    }));
  if (check.error) {
    logError('assertConnectionAllowed', check.error, ctx.c);
    throw unavailable();
  }
  if (!check.data.allowed)
    throw new TRPCError({ code: 'FORBIDDEN', message: 'Connection limit reached' });
};

export const createRateLimiterMiddleware = (config: {
  limiter: RatelimitConfig['limiter'];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  generatePrefix: (ctx: TrpcContext, input: any) => string;
}) =>
  t.middleware(async ({ next, ctx, input }) => {
    // No Redis configured (dev): no rate limiting. Set REDIS_URL before launch.
    if (!env.REDIS_URL) return next();
    const ratelimiter = new Ratelimit({
      redis: redis(),
      limiter: config.limiter,
      analytics: true,
      prefix: config.generatePrefix(ctx, input),
    });
    const finalIp = getConnInfo(ctx.c).remote.address ?? 'no-ip';
    const { success, limit, reset, remaining } = await ratelimiter.limit(finalIp);

    ctx.c.res.headers.append('X-RateLimit-Limit', limit.toString());
    ctx.c.res.headers.append('X-RateLimit-Remaining', remaining.toString());
    ctx.c.res.headers.append('X-RateLimit-Reset', reset.toString());

    if (!success) {
      console.log(`Rate limit exceeded for IP ${finalIp}.`);
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many requests. Please try again later.',
      });
    }

    return next();
  });
