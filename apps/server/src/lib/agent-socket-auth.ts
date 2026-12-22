import { withFreshDb } from './server-utils';
import { connection } from '../db/schema';
import { createAuth } from './auth';
import { eq } from 'drizzle-orm';

/**
 * Gate for the public `/agents/:party/:room` route (WebSocket upgrades and HTTP).
 *
 * `routeAgentRequest` exposes every Durable Object binding by kebab-cased name (the route
 * names it by its env binding), so
 * without this any internal object (zero-driver, zero-db, ...) is reachable.
 * Only the chat/sync agent is public, and only for the mailbox owner.
 *
 * Runs once per handshake, never per message, so streaming is unaffected. The session and the
 * mailbox's owner are read from the store each time: a mailbox changes hands and a member is
 * signed out while a cookie or a cached owner would still say otherwise.
 */

/** The env binding of the one public agent, as the agents router names a route. */
const PUBLIC_BINDING = 'ZERO_AGENT';

const ownerOf = (connectionId: string) =>
  withFreshDb(async (db) => {
    const [row] = await db
      .select({ userId: connection.userId })
      .from(connection)
      .where(eq(connection.id, connectionId))
      .limit(1);
    return row?.userId;
  });

const deny = (status: 401 | 403 | 404) =>
  new Response(status === 404 ? 'Not Found' : status === 401 ? 'Unauthorized' : 'Forbidden', {
    status,
  });

/** Returns a Response to reject the request, or undefined to let it through. */
export async function authorizeAgentRequest(
  req: Request,
  { className, name }: { className: string; name: string },
): Promise<Response | undefined> {
  if (className !== PUBLIC_BINDING) return deny(404);
  if (!req.headers.get('Cookie')) return deny(401);

  // Every room is one mailbox; a name that is no mailbox of the user's (e.g. 'general') is refused.
  const [session, ownerId] = await Promise.all([
    createAuth()
      .api.getSession({ headers: req.headers, query: { disableCookieCache: true } })
      .catch(() => null),
    ownerOf(name).catch(() => undefined),
  ]);

  const userId = session?.user?.id;
  if (!userId) return deny(401);
  if (ownerId !== userId) return deny(403);
  return undefined;
}
