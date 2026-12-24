/**
 * The AI's org context and mailbox memory. Every read and write takes the caller's scope and
 * filters on it here, so no caller can name another business's or mailbox's rows. Role checks
 * (only admins edit org context) belong to the route, as for the team pages.
 */
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { mailboxMemory, orgContext } from '../../../db/schema';
import { canUseMemory, memoryScope } from '../memory-gate';
import { recallContext } from '../../memory/recall';
import type * as dbSchema from '../../../db/schema';
import { ReasonError } from '../../error-reasons';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { TextTask } from '../../ai-models';
import { untrustedBlock } from '../untrusted';
import aiModels from '../../ai-models.json';
import type { AiScope } from '../scope';
import { sharedLayer } from './shared';
import config from './context.json';
import { z } from 'zod';

/** Any Postgres drizzle client on this schema: the app's, or a test's PGlite. */
export type Db = PgDatabase<PgQueryResultHKT, typeof dbSchema>;

const layerId = z.enum(['org', 'shared', 'mailbox', 'recall']);
/** Layers drawn from memory: left out for a caller that isn't our own AI (memory-gate). */
const memoryLayers = new Set<z.infer<typeof layerId>>(['shared', 'mailbox', 'recall']);
const count = z.number().int().positive();
const schema = z
  .object({
    org: z.object({ kinds: z.array(z.string().min(1)).min(1), bodyMaxChars: count }),
    /** What a mailbox can share with its business, and how much of it a prompt gets. */
    shared: z.object({
      kinds: z.array(z.enum(['fact', 'thread', 'label'])).min(1),
      inPrompt: count,
      maxMailboxes: count,
    }),
    memory: z.object({
      maxFacts: count,
      keyMaxChars: count,
      factMaxChars: count,
      /** How many of the newest facts a prompt gets; the rest stay stored. */
      inPrompt: count,
      /** Tighter limits for facts the agent writes from mail, which anyone can send. */
      agent: z.object({ maxFacts: count, factMaxChars: count }),
    }),
    /** Which layers each AI task puts in its prompt, in order; a key must be an AI task. */
    tasks: z.partialRecord(
      z.enum(Object.keys(aiModels) as [TextTask, ...TextTask[]]),
      z.array(layerId),
    ),
  })
  .strict();

export const contextConfig = schema.parse(config);

/** The business's context: profile, tone, products, policies, people. */
export const orgContextStore = (db: Db, scope: AiScope) => {
  const kind = z.enum(contextConfig.org.kinds as [string, ...string[]]);
  const where = (orgId: string, k?: string) =>
    and(eq(orgContext.organizationId, orgId), k ? eq(orgContext.kind, k) : undefined);
  return {
    list: async () =>
      scope.orgId
        ? db
            .select({
              kind: orgContext.kind,
              body: orgContext.body,
              updatedAt: orgContext.updatedAt,
            })
            .from(orgContext)
            .where(where(scope.orgId))
        : [],
    /** Sets one kind; a blank body removes it. Safe to run twice. */
    save: async (input: { kind: string; body: string; userId: string }) => {
      const orgId = scope.orgId;
      if (!orgId) throw new ReasonError('notInBusiness');
      const k = kind.parse(input.kind);
      const body = z.string().max(contextConfig.org.bodyMaxChars).parse(input.body).trim();
      if (!body) return void (await db.delete(orgContext).where(where(orgId, k)));
      await db
        .insert(orgContext)
        .values({ organizationId: orgId, kind: k, body, updatedBy: input.userId })
        .onConflictDoUpdate({
          target: [orgContext.organizationId, orgContext.kind],
          set: { body, updatedBy: input.userId, updatedAt: new Date() },
        });
    },
  };
};

/** What the AI knows for this mailbox, newest first. */
export const mailboxMemoryStore = (db: Db, open: AiScope) => {
  const scope = memoryScope(open);
  const { maxFacts, keyMaxChars, factMaxChars, agent } = contextConfig.memory;
  const mine = eq(mailboxMemory.connectionId, scope.connectionId);
  const one = (key: string) => and(mine, eq(mailboxMemory.key, key));
  const list = (limit = maxFacts) =>
    db
      .select({
        key: mailboxMemory.key,
        fact: mailboxMemory.fact,
        source: mailboxMemory.source,
        threadId: mailboxMemory.threadId,
        updatedAt: mailboxMemory.updatedAt,
      })
      .from(mailboxMemory)
      .where(mine)
      .orderBy(desc(mailboxMemory.updatedAt))
      .limit(limit);
  return {
    list,
    /**
     * Writes the fact under `key`, replacing any fact already there. Safe to run twice. The agent
     * can't replace a fact the user wrote, and has its own lower caps.
     */
    remember: async (input: {
      key: string;
      fact: string;
      source: 'user' | 'agent';
      threadId?: string;
    }) => {
      const byAgent = input.source === 'agent';
      const key = z.string().trim().min(1).max(keyMaxChars).parse(input.key);
      // One line: a fact goes into prompts one per line, so a break in mail text could pose as another.
      const fact = z
        .string()
        .trim()
        .min(1)
        .max(byAgent ? agent.factMaxChars : factMaxChars)
        .parse(input.fact.replace(/\s+/g, ' '));
      const m = mailboxMemory;
      await db.transaction(async (tx) => {
        // One writer per mailbox at a time, so two new keys can't both take the last free place.
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`mailbox_memory:${scope.connectionId}`}))`,
        );
        // The checks ride on the INSERT: a write is never served from Hyperdrive's read cache.
        const held = sql`(SELECT count(*) FROM ${m} WHERE ${mine})`;
        const heldByAgent = sql`(SELECT count(*) FROM ${m} WHERE ${mine} AND ${m.source} = 'agent')`;
        const exists = sql`EXISTS (SELECT 1 FROM ${m} WHERE ${one(key)})`;
        const userWrote = sql`EXISTS (SELECT 1 FROM ${m} WHERE ${one(key)} AND ${m.source} = 'user')`;
        const allowed = byAgent
          ? sql`NOT ${userWrote} AND (${exists} OR (${held} < ${maxFacts} AND ${heldByAgent} < ${agent.maxFacts}))`
          : sql`${exists} OR ${held} < ${maxFacts}`;
        const written = await tx.execute(sql`
          INSERT INTO ${m} (${sql.identifier(m.connectionId.name)}, ${sql.identifier(m.key.name)},
            ${sql.identifier(m.fact.name)}, ${sql.identifier(m.source.name)}, ${sql.identifier(m.threadId.name)},
            ${sql.identifier(m.updatedAt.name)})
          SELECT ${scope.connectionId}, ${key}, ${fact}, ${input.source}, ${input.threadId ?? null}, now()
          WHERE ${allowed}
          ON CONFLICT (${sql.identifier(m.connectionId.name)}, ${sql.identifier(m.key.name)}) DO UPDATE
            SET ${sql.identifier(m.fact.name)} = excluded.${sql.identifier(m.fact.name)},
              ${sql.identifier(m.source.name)} = excluded.${sql.identifier(m.source.name)},
              ${sql.identifier(m.threadId.name)} = COALESCE(excluded.${sql.identifier(m.threadId.name)}, ${m}.${sql.identifier(m.threadId.name)}),
              ${sql.identifier(m.updatedAt.name)} = excluded.${sql.identifier(m.updatedAt.name)}
          RETURNING 1`);
        if (rowsOf(written).length) return;
        const [mineNow] = await tx.select({ source: m.source }).from(m).where(one(key));
        if (byAgent && mineNow?.source === 'user') throw new ReasonError('memoryFactByUser');
        throw new ReasonError('memoryFull', {
          params: { max: byAgent ? Math.min(maxFacts, agent.maxFacts) : maxFacts },
        });
      });
    },
    forget: async (key: string) => void (await db.delete(mailboxMemory).where(one(key))),
    forgetAll: async () => void (await db.delete(mailboxMemory).where(mine)),
    /** Everything the AI holds for this mailbox, as data its owner can take away. */
    export: async () => ({
      mailbox: scope.connectionId,
      exportedAt: new Date().toISOString(),
      facts: await list(),
    }),
  };
};

/** postgres-js returns the rows; PGlite returns `{ rows }`. */
const rowsOf = (result: unknown): unknown[] =>
  Array.isArray(result) ? result : ((result as { rows?: unknown[] }).rows ?? []);

/** What the task is about: the user's words, and the thread open beside them. */
type TaskInput = { query: string; threadId?: string };

const layers: Record<
  z.infer<typeof layerId>,
  (db: Db, scope: AiScope, input: TaskInput) => Promise<string>
> = {
  org: async (db, scope) => {
    const rows = await orgContextStore(db, scope).list();
    const order = contextConfig.org.kinds;
    return rows
      .sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
      .map((r) => `About the business (${r.kind}):\n${r.body}`)
      .join('\n\n');
  },
  mailbox: async (db, scope) => {
    const facts = await mailboxMemoryStore(db, scope).list(contextConfig.memory.inPrompt);
    return untrustedBlock(
      'Facts noted for this mailbox, from its mail and its owner. Each starts with the thread it came from, if any',
      'mailbox_facts',
      // The reference goes first, so a fact's own text can't pass for it.
      facts.map(
        (f) =>
          `${f.threadId ? `thread ${f.threadId}, ` : ''}noted ${f.updatedAt.toISOString().slice(0, 10)}: ${f.fact}`,
      ),
    );
  },
  shared: sharedLayer,
  recall: (_db, scope, input) => recallContext(scope, input),
};

/** The context block a task's prompt gets: its configured layers, in order. Empty if none. */
export const contextFor = async (
  db: Db,
  scope: AiScope,
  task: TextTask,
  input: TaskInput = { query: '' },
) => {
  const blocks = await Promise.all(
    (contextConfig.tasks[task] ?? [])
      .filter((id) => canUseMemory(scope) || !memoryLayers.has(id))
      .map((id) => layers[id](db, scope, input)),
  );
  return blocks.filter(Boolean).join('\n\n');
};
