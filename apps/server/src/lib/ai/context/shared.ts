/**
 * What a member shares with their business, and what each AI may read across mailboxes. Every
 * read checks, in the same query, that the mailbox is still the reader's or still in the business,
 * so a grant or share left behind by a handover or a member leaving is never read.
 */
import { connection, mailboxGrant, mailboxMemory, orgShare } from '../../../db/schema';
import { and, desc, eq, exists, inArray, ne, sql } from 'drizzle-orm';
import { mailProviders } from '../../mail-providers';
import { recallContext } from '../../memory/recall';
import { memoryScope, ourAi } from '../memory-gate';
import { ReasonError } from '../../error-reasons';
import { untrustedBlock } from '../untrusted';
import { memberBusiness } from '../../teams';
import { contextConfig, type Db } from '.';
import type { AiScope } from '../scope';
import { uncached } from '../../../db';
import { z } from 'zod';

/** Providers whose mail AI memory can recall: only their mailboxes are read across or shared. */
const recallProviders = () => mailProviders.filter((p) => p.capabilities.recall).map((p) => p.id);

/** The holder's other mailboxes, each with whether this one's AI may always read it. */
export const otherMailboxes = (db: Db, open: AiScope) => {
  const scope = memoryScope(open);
  return db
    .select({
      id: connection.id,
      email: connection.email,
      always: sql<boolean>`${mailboxGrant.connectionId} IS NOT NULL`,
    })
    .from(connection)
    .leftJoin(
      mailboxGrant,
      and(
        eq(mailboxGrant.connectionId, scope.connectionId),
        eq(mailboxGrant.readsConnectionId, connection.id),
      ),
    )
    .where(
      and(
        eq(connection.userId, scope.userId),
        ne(connection.id, scope.connectionId),
        inArray(connection.providerId, recallProviders()),
        uncached,
      ),
    );
};

/** Lets this mailbox's AI always read `readsId`, or stops it; only another mailbox the holder holds. */
export const setMailboxGrant = async (db: Db, scope: AiScope, readsId: string, always: boolean) => {
  const g = mailboxGrant;
  const pair = and(eq(g.connectionId, scope.connectionId), eq(g.readsConnectionId, readsId));
  if (!always) return void (await db.delete(g).where(pair));
  if (!(await otherMailboxes(db, scope)).some((m) => m.id === readsId))
    throw new ReasonError('connectionUnavailable');
  await db
    .insert(g)
    .values({ connectionId: scope.connectionId, readsConnectionId: readsId })
    .onConflictDoNothing();
};

export type ShareKind = (typeof contextConfig.shared.kinds)[number];

/** This mailbox's shares with its business, for its holder. */
export const orgShareStore = (db: Db, open: AiScope) => {
  const scope = memoryScope(open);
  const mine = eq(orgShare.connectionId, scope.connectionId);
  const one = (k: ShareKind, ref: string) => and(mine, eq(orgShare.kind, k), eq(orgShare.ref, ref));
  return {
    list: () => db.select({ kind: orgShare.kind, ref: orgShare.ref }).from(orgShare).where(mine),
    share: async (input: { kind: ShareKind; ref: string }) => {
      const orgId = scope.orgId;
      if (!orgId) throw new ReasonError('notInBusiness');
      const k = z.enum(contextConfig.shared.kinds).parse(input.kind);
      const ref = z.string().trim().min(1).parse(input.ref);
      const [box] = await db
        .select({ id: connection.id })
        .from(connection)
        .where(
          and(
            eq(connection.id, scope.connectionId),
            inArray(connection.providerId, recallProviders()),
          ),
        );
      // A share the business's AI could never recall would only mislead.
      if (!box) throw new ReasonError('mailboxLacksFeature');
      await db.transaction(async (tx) => {
        // A shared fact is the holder's now: mail can no longer rewrite what the business reads.
        if (k === 'fact')
          await tx
            .update(mailboxMemory)
            .set({ source: 'user' })
            .where(
              and(eq(mailboxMemory.connectionId, scope.connectionId), eq(mailboxMemory.key, ref)),
            );
        await tx
          .insert(orgShare)
          .values({
            organizationId: orgId,
            connectionId: scope.connectionId,
            kind: k,
            ref,
            sharedBy: scope.userId,
          })
          .onConflictDoNothing();
      });
    },
    unshare: async (k: ShareKind, ref: string) =>
      void (await db.delete(orgShare).where(one(k, ref))),
    /** On forget: a fact later written under the same key is not shared again. */
    unshareFacts: async () =>
      void (await db.delete(orgShare).where(and(mine, eq(orgShare.kind, 'fact')))),
  };
};

type TaskInput = { query: string; threadId?: string };

/** The business's shared facts, then shared mail that bears on `query`, per sharing mailbox. */
export const sharedLayer = async (db: Db, scope: AiScope, input: TaskInput) => {
  const orgId = memoryScope(scope).orgId;
  if (!orgId) return '';
  const { inPrompt, maxMailboxes } = contextConfig.shared;
  const c = connection;
  const rows = await db
    .select({
      connectionId: orgShare.connectionId,
      userId: c.userId,
      email: c.email,
      kind: orgShare.kind,
      ref: orgShare.ref,
      fact: mailboxMemory.fact,
    })
    .from(orgShare)
    .innerJoin(c, eq(c.id, orgShare.connectionId))
    .leftJoin(
      mailboxMemory,
      and(
        eq(orgShare.kind, 'fact'),
        eq(mailboxMemory.connectionId, orgShare.connectionId),
        eq(mailboxMemory.key, orgShare.ref),
      ),
    )
    .where(
      and(
        eq(orgShare.organizationId, orgId),
        exists(memberBusiness(db, { userId: c.userId, email: c.email, organizationId: orgId })),
      ),
    )
    .orderBy(desc(orgShare.createdAt));
  const sharers = Map.groupBy(
    rows.filter((r) => r.kind !== 'fact'),
    (r) => r.connectionId,
  );
  // shortcut: the first maxMailboxes sharers only, one recall each; rank sharers if businesses outgrow it.
  const recalled = await Promise.all(
    [...sharers].slice(0, maxMailboxes).map(([connectionId, refs]) =>
      recallContext(ourAi({ orgId, connectionId, userId: refs[0]!.userId }), input, {
        heading: `Mail ${refs[0]!.email} shares with the business`,
        within: {
          threads: refs.filter((r) => r.kind === 'thread').map((r) => r.ref),
          labels: refs.filter((r) => r.kind === 'label').map((r) => r.ref),
        },
      }),
    ),
  );
  const facts = rows.flatMap((r) => (r.fact ? [r.fact] : [])).slice(0, inPrompt);
  const shared = untrustedBlock('Facts members share with the business', 'shared_facts', facts);
  return [shared, ...recalled].filter(Boolean).join('\n\n');
};
