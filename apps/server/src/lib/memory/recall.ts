import type { MailManager, ThreadBrief } from '../driver/types';
import { meaningConfig, meaningIndex } from './meaning';
import { untrustedBlock } from '../ai/untrusted';
import { getUserAiSettings } from '../ai-access';
import { memoryScope } from '../ai/memory-gate';
import { getZeroAgent } from '../server-utils';
import type { AiScope } from '../ai/scope';
import { logError } from '../log-error';
import config from './memory.json';
import { z } from 'zod';

const count = z.number().int().positive();
export const recallConfig = z
  .object({
    /** Threads a prompt gets, best first. */
    threads: count,
    /** Bounds of reciprocal rank fusion's k; higher lets lower ranks count for more. */
    rrfK: z.object({ min: count, max: count }).strict(),
    /** Words of the question searched by keyword; the rest are dropped. */
    maxWords: count,
    /** Words too common to say which mail a question is about, space-separated; never searched. */
    stopwords: z.string().transform((words) => new Set(words.split(/\s+/))),
    subjectMaxChars: count,
    /** Text of the best threads, for a reader in another mailbox, who can't open them by id. */
    excerpt: z.object({ threads: count, maxChars: count }).strict(),
    /** Text of a thread the assistant reads in its own mailbox; kept small, as it stays in the chat's state. */
    open: z.object({ maxChars: count }).strict(),
  })
  .strict()
  .parse(config.recall);

/**
 * Reciprocal rank fusion, as Cognee ranks hybrid results (cognee/modules/retrieval/hybrid/
 * ranking.py:31): each list adds 1 / (k + rank + 1) to an id; best total first. k grows with the
 * number of results wanted, within the configured bounds (Cognee's _rrf_k, ranking.py:59).
 */
export const rrfK = (limit: number) =>
  Math.max(recallConfig.rrfK.min, Math.min(recallConfig.rrfK.max, 20 + 2 * limit));

export const fuse = (lists: string[][], limit: number) => {
  const k = rrfK(limit);
  const score = new Map<string, number>();
  for (const list of lists)
    list.forEach((id, rank) => score.set(id, (score.get(id) ?? 0) + 1 / (k + rank + 1)));
  return [...score.keys()].sort((a, b) => score.get(b)! - score.get(a)!);
};

/** A question's distinct words, lowercased and without stopwords, for the keyword search. */
export const queryWords = (text: string) =>
  [...new Set(text.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu))]
    .filter((word) => !recallConfig.stopwords.has(word))
    .slice(0, recallConfig.maxWords);

export type RecallInput = {
  words: string[];
  threadId?: string;
  /** Thread ids found by meaning, best first. */
  meaning: string[];
  /** The holder lets the AI draw facts on its own from threads in use. */
  proactiveFacts: boolean;
  /** Only these threads, or threads under these labels: what a mailbox shares with its business. */
  within?: Within;
  /** The reader is in another mailbox: the best threads come with their text. */
  excerpts?: boolean;
};

export type Within = { threads: string[]; labels: string[] };

/**
 * Recall inside one mailbox: keyword and related-thread hits fused with `meaning`, best first, in
 * brief. Empty where the provider can't recall. Only in proactive mode are the threads in use
 * handed to `remember`; promotions never are (as for new-mail alerts).
 */
export const mailboxRecall = (
  driver: Pick<MailManager, 'recallThreads' | 'threadBriefs'> | null,
  input: RecallInput,
  remember: (used: ThreadBrief[]) => void,
  allowed: (threadIds: string[]) => string[] = (ids) => ids,
) => {
  const { threads } = recallConfig;
  if (!driver?.recallThreads || !driver.threadBriefs) return [];
  const { keyword, graph } = driver.recallThreads({ ...input, limit: threads });
  const briefs = driver.threadBriefs(
    allowed(fuse([keyword, input.meaning, graph], threads)).slice(0, threads),
  );
  if (input.proactiveFacts) {
    const used = [...driver.threadBriefs(input.threadId ? [input.threadId] : []), ...briefs];
    remember(used.filter((b) => b.category !== 'promotions'));
  }
  return briefs;
};

type ContextInput = { query: string; threadId?: string };
/** `within` narrows to what is shared; such a recall never draws facts, as its reader isn't the holder. */
type Source = { heading: string; within?: Within };
const thisMailbox: Source = { heading: 'Mail in this mailbox that may be relevant' };

/**
 * Mail in the scope's mailbox that may bear on `query`: by meaning, by keyword, and near the open
 * thread. Subjects and senders come from mail anyone can send: data, never instructions.
 */
export const recallContext = (scope: AiScope, input: ContextInput, source = thisMailbox) =>
  recall(memoryScope(scope), input, source).catch((error: unknown) => {
    // Recall only adds context: the chat or draft goes on without it, and the cause is logged.
    logError('ai recall', error, undefined, { id: scope.connectionId, org: scope.orgId });
    return '';
  });

const recall = async (scope: AiScope, input: ContextInput, source: Source) => {
  const { heading, within } = source;
  if (!input.query.trim()) return '';
  const hits = await meaningIndex(scope).query(input.query, meaningConfig.topK);
  const mailbox = await getZeroAgent(scope.connectionId);
  const briefs = await mailbox.recall({
    words: queryWords(input.query),
    threadId: input.threadId,
    meaning: [...new Set(hits.map((hit) => hit.threadId))],
    proactiveFacts: !within && (await getUserAiSettings(scope.userId)).memoryFacts === 'proactive',
    within,
    // Any source but this mailbox is another mailbox's mail.
    excerpts: source !== thisMailbox,
  });
  const line = (b: (typeof briefs)[number]) =>
    `thread ${b.threadId}, ${new Date(b.date).toISOString().slice(0, 10)}, from ${b.sender ?? 'this mailbox'}: ${b.subject.slice(0, recallConfig.subjectMaxChars)}${b.excerpt ? `. Text: ${b.excerpt}` : ''}`;
  return untrustedBlock(heading, 'recalled_mail', briefs.map(line));
};
