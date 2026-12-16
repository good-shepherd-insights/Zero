/**
 * Pending IMAP OAuth sign-ins (state -> PKCE verifier), kept between /start and /callback.
 * Rows live in the verification table, Better Auth's table for short-lived tokens, under an
 * `imap-oauth:` identifier. A state is taken once: the delete that reads it also removes it.
 */
import { and, eq, like, lte } from 'drizzle-orm';
import { verification } from '../../db/schema';
import type { withDb } from '../server-utils';
import { OAUTH_PROVIDERS, type ImapOAuthProvider } from './oauth';
import { z } from 'zod';

const pendingSchema = z.object({
  userId: z.string().min(1),
  provider: z.custom<ImapOAuthProvider>(
    (value) => typeof value === 'string' && Object.hasOwn(OAUTH_PROVIDERS, value),
  ),
  verifier: z.string().min(1),
  loginHint: z.string().optional(),
});

export type PendingOAuthState = z.infer<typeof pendingSchema>;

/** The stored row's sign-in, or null when it isn't one (corrupt or from another shape). */
const parsePending = (value: string): PendingOAuthState | null => {
  try {
    const parsed = pendingSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
};

const PREFIX = 'imap-oauth:';

export const oauthStateStore = (run: typeof withDb) => ({
  /** Saves a state for `ttlSeconds`, and drops this flow's states that expired unused. */
  put: (state: string, pending: PendingOAuthState, ttlSeconds: number) =>
    run(async (db) => {
      const now = new Date();
      await db
        .delete(verification)
        .where(and(like(verification.identifier, `${PREFIX}%`), lte(verification.expiresAt, now)));
      await db.insert(verification).values({
        id: crypto.randomUUID(),
        identifier: PREFIX + state,
        value: JSON.stringify(pending),
        expiresAt: new Date(now.getTime() + ttlSeconds * 1000),
        createdAt: now,
        updatedAt: now,
      });
    }),

  /** The state's pending sign-in, once: null when unknown, already taken, expired or invalid. */
  take: (state: string) =>
    run(async (db): Promise<PendingOAuthState | null> => {
      const [row] = await db
        .delete(verification)
        .where(eq(verification.identifier, PREFIX + state))
        .returning({ value: verification.value, expiresAt: verification.expiresAt });
      if (!row || row.expiresAt <= new Date()) return null;
      return parsePending(row.value);
    }),
});
