import {
  durableObjectStore,
  durationMs,
  type RateLimit,
  type RateLimitStore,
} from '../lib/rate-limit-store';
import { getActiveConnection, getZeroDB } from '../lib/server-utils';
import type { HonoContext, HonoVariables } from '../ctx';
import { withServerTiming } from '../lib/server-timing';
import { getConnInfo } from 'hono/cloudflare-workers';
import { assertAiEnabled } from '../lib/ai-access';
import { initTRPC, TRPCError } from '@trpc/server';

import { RATE_LIMITS, type RateLimitName, type RouteLimit } from '../lib/rate-limits';
import { logError, requestIdOf } from '../lib/log-error';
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

/** How long one rate-limit store call may take before the check counts as failed. */
const RATE_LIMIT_TIMEOUT_MS = 2_000;

/**
 * Limits one route (lib/rate-limits), per signed-in user or per IP, and across everyone too
 * where the route has a `global` limit. When the limit can't be checked (no session or IP, a
 * failing or slow store), a `failClosed` route refuses the request; others let it through and log.
 */
export const createRateLimiterMiddleware = (name: RateLimitName, store?: RateLimitStore) =>
  routeLimiter(name, RATE_LIMITS[name], store);

/** The limiter for any route limit; `createRateLimiterMiddleware` is it for the configured ones. */
export const routeLimiter = (
  name: string,
  { failClosed, global, ...limit }: RouteLimit,
  store: RateLimitStore = durableObjectStore,
) => {
  // Each store call gets its own time budget: two cold Durable Objects in a row can outrun one.
  const check = async (key: string, { tokens, window }: RateLimit) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([
      store.limit(`ratelimit:${name}:${key}`, tokens, durationMs(window)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Rate limit check timed out')),
          RATE_LIMIT_TIMEOUT_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));
  };
  // The caller's own count first; the global one is spent only on a request that passes it.
  const checkBoth = async (who: string) => {
    const mine = await check(who, limit);
    const everyone = mine.success && global ? await check('global', global) : undefined;
    return { mine, passed: mine.success && everyone?.success !== false };
  };

  return t.middleware(async ({ next, ctx }) => {
    const unchecked = (error: Error) => {
      if (failClosed) throw error;
      logError(`rate limit ${name}`, error, ctx.c, { level: 'warn' });
      return next();
    };
    const who = ctx.sessionUser?.id ?? getConnInfo(ctx.c).remote.address;
    // Never pooled into one shared key: that would let one client lock everyone else out.
    if (!who)
      return unchecked(
        new TRPCError({ code: 'BAD_REQUEST', message: 'This request could not be identified' }),
      );
    const result = await checkBoth(who).catch((error: Error) => error);
    if (result instanceof Error) return unchecked(result);

    const { mine, passed } = result;
    ctx.c.res.headers.append('X-RateLimit-Limit', mine.limit.toString());
    ctx.c.res.headers.append('X-RateLimit-Remaining', mine.remaining.toString());
    ctx.c.res.headers.append('X-RateLimit-Reset', mine.reset.toString());

    if (!passed) {
      console.log(`Rate limit exceeded: ${name}`);
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many requests. Please try again later.',
      });
    }

    return next();
  });
};
