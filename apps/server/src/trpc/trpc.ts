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

import { requestIdOf } from '../lib/log-error';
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

/** How long a rate-limit check may take; past it the request is refused. */
const RATE_LIMIT_TIMEOUT_MS = 2_000;
// One limit per name: call sites sharing a name share the same counters.
const rateLimitNames = new Map<string, string>();

/**
 * Limits one call site: per signed-in user, or per IP without a session. If the store fails or
 * does not answer in time, the request is refused (never let through unlimited).
 */
export const createRateLimiterMiddleware = (
  config: { name: string; limit: RateLimit },
  store: RateLimitStore = durableObjectStore,
) => {
  const { tokens, window } = config.limit;
  const signature = `${tokens}|${window}`;
  const existing = rateLimitNames.get(config.name);
  if (existing && existing !== signature) {
    throw new Error(`Rate limit "${config.name}" is already declared with a different limit`);
  }
  rateLimitNames.set(config.name, signature);
  const windowMs = durationMs(window);

  return t.middleware(async ({ next, ctx }) => {
    const identifier = ctx.sessionUser?.id ?? getConnInfo(ctx.c).remote.address ?? 'no-ip';
    let timer: ReturnType<typeof setTimeout> | undefined;
    const { success, limit, reset, remaining } = await Promise.race([
      store.limit(`ratelimit:${config.name}:${identifier}`, tokens, windowMs),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error('Rate limit check timed out')),
          RATE_LIMIT_TIMEOUT_MS,
        );
      }),
    ]).finally(() => clearTimeout(timer));

    ctx.c.res.headers.append('X-RateLimit-Limit', limit.toString());
    ctx.c.res.headers.append('X-RateLimit-Remaining', remaining.toString());
    ctx.c.res.headers.append('X-RateLimit-Reset', reset.toString());

    if (!success) {
      console.log(`Rate limit exceeded: ${config.name}`);
      throw new TRPCError({
        code: 'TOO_MANY_REQUESTS',
        message: 'Too many requests. Please try again later.',
      });
    }

    return next();
  });
};
