import type { DriverRpcDO } from '../routes/agent/rpc';
import { disposeRpc, scopedRpc } from './scoped-rpc';
import { getContext } from 'hono/context-storage';
import { ReasonError } from './error-reasons';
import type { HonoContext } from '../ctx';
import { createDb, type DB } from '../db';
import { createClient } from 'dormroom';
import type { DbRpcDO } from '../main';
import { env } from '../env';

/** One Postgres connection for the length of `run`. */
export const withDb = async <T>(run: (db: DB) => Promise<T>) => {
  const { db, conn } = createDb(env.HYPERDRIVE.connectionString);
  try {
    return await run(db);
  } finally {
    await conn.end();
  }
};

/**
 * As `withDb`, for reads that decide who may do what: Hyperdrive answers a plain read from its cache
 * for up to 75 seconds, and caches nothing inside a transaction. For a single read, `uncached` is less.
 */
export const withFreshDb = <T>(run: (db: DB) => Promise<T>) =>
  // A transaction has all of a DB's queries; only the raw client is missing.
  withDb((db) => db.transaction((tx) => run(tx as unknown as DB)));

export const getZeroDB = async (userId: string) => {
  return scopedRpc<DbRpcDO>(async () => {
    const stub = env.ZERO_DB.get(env.ZERO_DB.idFromName(userId));
    return stub.setMetaData(userId);
  });
};

export const getZeroClient = async (connectionId: string, executionCtx: ExecutionContext) => {
  const agent = createClient({
    doNamespace: env.ZERO_DRIVER,
    ctx: executionCtx,
    configs: [{ name: connectionId }],
  }).stub;

  await agent.rememberName(connectionId);
  await agent.setupAuth();

  return agent;
};

export const getZeroAgent = async (
  connectionId: string,
  options: { initializeAuth?: boolean } = {},
) => {
  // initializeAuth:false is for what the mailbox answers from its own store (cached reads, its
  // outbox), once the caller has checked whose mailbox it is. Provider operations keep the default.
  const client = scopedRpc<DriverRpcDO>(async () => {
    const stub = env.ZERO_DRIVER.get(env.ZERO_DRIVER.idFromName(connectionId));
    const target = await stub.setMetaData(connectionId, options.initializeAuth !== false);
    try {
      if (options.initializeAuth !== false) await target.setupAuth();
      return target;
    } catch (error) {
      disposeRpc(target);
      throw error;
    }
  });
  return client;
};

export const getZeroSocketAgent = async (connectionId: string) =>
  env.ZERO_AGENT.get(env.ZERO_AGENT.idFromName(connectionId));

/**
 * The mailbox the request's tab shows, which it names in X-Mailbox-Id: only the person's own, and
 * never another one in its place. A request that names none gets the one opened last.
 */
export const findOpenConnection = async (userId: string) => {
  const db = await getZeroDB(userId);
  const asked = getContext<HonoContext>().req.header('X-Mailbox-Id');
  if (!asked) return db.findActiveConnection();
  const own = await db.findUserConnection(asked);
  if (!own) throw new ReasonError('openMailboxGone');
  return own;
};

export const getActiveConnection = async () => {
  const c = getContext<HonoContext>();
  const { sessionUser } = c.var;
  if (!sessionUser) throw new Error('Session Not Found');

  const activeConnection = await findOpenConnection(sessionUser.id);
  if (!activeConnection) {
    console.error(`No connections found for user ${sessionUser.id}`);
    throw new Error('No connections found for user');
  }

  return activeConnection;
};

export const verifyToken = async (token: string) => {
  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${token}`, {
    method: 'GET',
    headers: {
      'Content-Type': 'application/json',
    },
  });

  if (!response.ok) {
    throw new Error(`Failed to verify token: ${await response.text()}`);
  }

  const data: unknown = await response.json();
  return !!data;
};
