import type { DriverRpcDO } from '../routes/agent/rpc';
import { disposeRpc, scopedRpc } from './scoped-rpc';
import { getContext } from 'hono/context-storage';
import type { HonoContext } from '../ctx';
import { createClient } from 'dormroom';
import type { DbRpcDO } from '../main';
import { createDb, type DB } from '../db';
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

  await agent.setName(connectionId);
  await agent.setupAuth();

  return agent;
};

export const getZeroAgent = async (
  connectionId: string,
  options: { initializeAuth?: boolean } = {},
) => {
  // initializeAuth:false is only for cached reads after the caller has verified
  // the user's active connection. Provider operations retain the default setup.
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

export const getZeroSocketAgent = async (connectionId: string) => {
  const stub = env.ZERO_AGENT.get(env.ZERO_AGENT.idFromName(connectionId));
  await stub.setName(connectionId);
  return stub;
};

export const getActiveConnection = async () => {
  const c = getContext<HonoContext>();
  const { sessionUser } = c.var;
  if (!sessionUser) throw new Error('Session Not Found');

  const db = await getZeroDB(sessionUser.id);

  const activeConnection = await db.findActiveConnection();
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
