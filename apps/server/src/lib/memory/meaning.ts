import { getEmbeddingVector } from '../../pipelines.effect';
import { ownMetadata, vectorId } from '../ai/vectors';
import type { AiScope } from '../ai/scope';
import { logError } from '../log-error';
import config from './memory.json';
import { env } from '../../env';
import { z } from 'zod';

export type MeaningItem = { messageId: string; threadId: string; text: string };
export type MeaningHit = { messageId: string; threadId: string; score: number };

/** Search by meaning over one mailbox's mail. Opened for a scope, so no call can name another. */
export interface MeaningIndex {
  /** Of these messages, the ones not indexed yet. */
  missing(messageIds: string[]): Promise<string[]>;
  /** Saves every item that embeds; returns how many did not, so the caller can retry them. */
  upsert(items: MeaningItem[]): Promise<{ failed: number }>;
  query(text: string, topK: number): Promise<MeaningHit[]>;
  remove(messageIds: string[]): Promise<void>;
}

/**
 * Vectorize. The query filters on `connection`, which needs a string metadata index on it,
 * created before the vectors are written (older ones must be re-upserted):
 * https://developers.cloudflare.com/vectorize/reference/metadata-filtering/
 * Hits are re-checked against the scope, so a missing index can starve recall but never leak.
 */
const vectorize = (scope: AiScope): MeaningIndex => {
  const index = env.VECTORIZE_MESSAGE;
  const { connectionId } = scope;
  const id = (messageId: string) => vectorId(connectionId, messageId);
  return {
    missing: async (messageIds) => {
      const ids = await Promise.all(messageIds.map(id));
      const held = new Set<string>();
      // In twenties, as the workflow read them before; Vectorize documents no getByIds cap.
      for (let i = 0; i < ids.length; i += 20)
        for (const v of await index.getByIds(ids.slice(i, i + 20))) held.add(v.id);
      return messageIds.filter((_, i) => !held.has(ids[i]));
    },
    upsert: async (items) => {
      const settled = await Promise.allSettled(
        items.map(async ({ messageId, threadId, text }) => {
          const values = await getEmbeddingVector(text, scope);
          if (!values) throw new Error('Nothing to embed');
          const metadata = { connection: connectionId, thread: threadId, message: messageId };
          return { id: await id(messageId), values, metadata };
        }),
      );
      const vectors = settled.flatMap((s) => {
        if (s.status === 'fulfilled') return [s.value];
        logError('embed message', s.reason, undefined, { id: connectionId, org: scope.orgId });
        return [];
      });
      if (vectors.length) await index.upsert(vectors);
      return { failed: items.length - vectors.length };
    },
    query: async (text, topK) => {
      const values = await getEmbeddingVector(text, scope);
      if (!values) return [];
      const { matches } = await index.query(values, {
        topK,
        filter: { connection: connectionId },
        returnMetadata: 'all',
      });
      return matches.flatMap((match) => {
        const meta = ownMetadata(match, connectionId);
        return typeof meta?.thread === 'string' && typeof meta.message === 'string'
          ? [{ messageId: meta.message, threadId: meta.thread, score: match.score }]
          : [];
      });
    },
    remove: async (messageIds) => {
      // shortcut: 1000 a call, Vectorize's upsert cap; its delete cap is undocumented.
      for (let i = 0; i < messageIds.length; i += 1000)
        await index.deleteByIds(await Promise.all(messageIds.slice(i, i + 1000).map(id)));
    },
  };
};

const providers = { vectorize } satisfies Record<string, (scope: AiScope) => MeaningIndex>;

export const meaningConfig = z
  .object({
    provider: z.enum(Object.keys(providers) as [keyof typeof providers]),
    maxChars: z.number().int().positive(),
    /** Vectorize returns at most 50 with metadata. */
    topK: z.number().int().min(1).max(50),
  })
  .strict()
  .parse(config.meaning);

/** The configured meaning index, opened for one mailbox. */
export const meaningIndex = (scope: AiScope) => providers[meaningConfig.provider](scope);
