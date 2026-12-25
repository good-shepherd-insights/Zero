/*
 * Licensed to Zero Email Inc. under one or more contributor license agreements.
 * You may not use this file except in compliance with the Apache License, Version 2.0 (the "License").
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * Reuse or distribution of this file requires a license from Zero Email Inc.
 */

import {
  parseStoredThreadSummary,
  repairStoredThreadSummary,
  resolveStoredThreadSummary,
  toStoredThreadSummary,
  toThreadListSummary,
  type StoredThreadSummary,
  type ThreadListSummary,
} from '../../lib/thread-list-summary';
import {
  isDurableLabelMutation,
  normalizeDurableLabelMutation,
  splitLabelMutation,
  IN_FOLDER_SQL,
  isSyntheticLabel,
  updatesLabelIndex,
} from '../../lib/mail-label-policy';
import type {
  IGetThreadResponse,
  IGetThreadsResponse,
  MailManager,
  OutreachMethods,
  OutreachSending,
  ThreadBrief,
} from '../../lib/driver/types';
import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  generateText,
  isStepCount,
  streamText,
} from 'ai';
import { type IOutgoingMessage, type ISnoozeBatch, type ParsedMessage } from '../../types';
import { OutgoingMessageType, type OutgoingMessage } from './types';
import { ownerAiScope, type AiScope } from '../../lib/ai/scope';
import { logError, scrub } from '../../lib/log-error';
import { ourAi } from '../../lib/ai/memory-gate';
import { FOLDERS } from '../../lib/utils';

const storedSummaryJson = (thread: IGetThreadResponse) => {
  const summary = toStoredThreadSummary(thread);
  return summary ? JSON.stringify(summary) : null;
};
import {
  archiveChats,
  deleteAllAttachments,
  deleteAttachments,
  referencedAttachmentIds,
  resolveFilesForModel,
  sweepOrphanedAttachments,
} from '../../lib/chat-attachments';
import {
  DRAFT_GONE,
  notHeld,
  Outbox,
  orRefusal,
  type OutboxCalls,
  type SendTry,
} from '../../lib/outbox';
import {
  holdChat,
  isHeld,
  settleHold,
  SETTLE_AFTER_SECONDS,
  type ChatHold,
} from '../../lib/chat-hold';
import {
  MailContactStore,
  type ContactCalls,
  type ContactMailbox,
} from '../../lib/mail-contact-store';
import {
  mailboxRecall,
  recallConfig,
  type RecallInput,
  type Within,
} from '../../lib/memory/recall';
import { getZeroAgent, getZeroSocketAgent, withDb, withFreshDb } from '../../lib/server-utils';
import { findMailProvider, mailProvider, type RoutedMailbox } from '../../lib/mail-providers';
import { MailSendError, outreachRefusal, type OutreachAnswer } from '../../lib/driver/types';
import { generateWhatUserCaresAbout, type UserTopic } from '../../lib/analyze/interests';
import { GmailQuotaDeferredError, unwrapGmailError } from '../../lib/gmail-quota-error';
import { htmlToText, threadToXML } from '../../thread-workflow-utils/workflow-utils';
import { LIVE_AI_THREAD_LIMIT, selectAiThreads } from '../../lib/thread-ai-dispatch';
import { disconnectedTokens, isConnectionActive } from '../../lib/connection-status';
import { MailLabelStore, type LabelStorage } from '../../lib/mail-label-store';
import { AIChatAgent, type OnChatMessageOptions } from '@cloudflare/ai-chat';
import { userSettingsSchema, type CreateDraftData } from '../../lib/schemas';
import { connection, connectionImap, userSettings } from '../../db/schema';
import { learnWritingStyle } from '../../services/writing-style-service';
import { gmailDeliveryFailure } from '../../lib/gmail-delivery-failure';
import { drainFacts, rememberThreadNow } from '../../lib/memory/facts';
import { compileLabelMatcher } from '../../lib/mail-search-overlay';
import { aiErrorReason, startMailboxAi } from '../../lib/ai-access';
import { scheduleMailContinuation } from '../../lib/mail-schedule';
import { ConnectedMarketing } from '../../lib/outreach/connected';
import { assistantSystem } from '../../lib/ai/context/assistant';
import { MailHistoryStore } from '../../lib/mail-history-store';
import { MailCleanupStore } from '../../lib/mail-cleanup-store';
import { fateOf, notStarted } from '../../lib/driver/send-fate';
import { searchAssistantSystemPrompt } from '../../lib/prompts';
import { MailSearchStore } from '../../lib/mail-search-store';
import { withGmailPriority } from '../../lib/gmail-priority';
import { MailDraftStore } from '../../lib/mail-draft-store';
import { MailCountStore } from '../../lib/mail-count-store';
import { Migratable, Queryable, Transfer } from 'dormroom';
import { marketingTerms } from '../../lib/outreach/terms';
import { logAiCall, modelFor } from '../../lib/ai-models';
import { namedMailbox } from '../../lib/mailbox-profile';
import { FactQueue } from '../../lib/memory/fact-queue';
import { withRetry } from '../../lib/gmail-rate-limit';
import { sendCopies } from '../../lib/outreach/copies';
import { forgetMemory } from '../../lib/memory/forget';
import { ReasonError } from '../../lib/error-reasons';
import { wipeMailbox } from '../../lib/wipe-mailbox';
import { ConversationStore } from './conversations';
import { chatTools } from '../../lib/execute-tool';
import { otherMailboxTools, tools } from './tools';
import { mailTypeOf } from '../../lib/mail-types';
import type { gmail_v1 } from '@googleapis/gmail';
import { Agent, type Connection } from 'agents';
import { envInt } from '../../lib/env-values';
import { env, type ZeroEnv } from '../../env';
import { signed } from '../../lib/sign-mail';
import { isV4Message } from './v4-messages';
import { createDb } from '../../db';
import { DriverRpcDO } from './rpc';
import { eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { z } from 'zod';

const shouldDropTables = false;
const maxCount = 20;
const shouldLoop = env.THREAD_SYNC_LOOP !== 'false';

// Error types for getUserTopics
export class StorageError extends Error {
  readonly _tag = 'StorageError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'StorageError';
    this.cause = cause;
  }
}

export class LabelRetrievalError extends Error {
  readonly _tag = 'LabelRetrievalError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'LabelRetrievalError';
    this.cause = cause;
  }
}

export class TopicGenerationError extends Error {
  readonly _tag = 'TopicGenerationError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'TopicGenerationError';
    this.cause = cause;
  }
}

export class LabelCreationError extends Error {
  readonly _tag = 'LabelCreationError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'LabelCreationError';
    this.cause = cause;
  }
}

export class BroadcastError extends Error {
  readonly _tag = 'BroadcastError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'BroadcastError';
    this.cause = cause;
  }
}

// Error types for syncThread
export class ThreadSyncError extends Error {
  readonly _tag = 'ThreadSyncError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'ThreadSyncError';
    this.cause = cause;
  }
}

export class DriverUnavailableError extends Error {
  readonly _tag = 'DriverUnavailableError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'DriverUnavailableError';
    this.cause = cause;
  }
}

export class ThreadDataError extends Error {
  readonly _tag = 'ThreadDataError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'ThreadDataError';
    this.cause = cause;
  }
}

export class DateNormalizationError extends Error {
  readonly _tag = 'DateNormalizationError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'DateNormalizationError';
    this.cause = cause;
  }
}

// Error types for syncThreads
export class FolderSyncError extends Error {
  readonly _tag = 'FolderSyncError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'FolderSyncError';
    this.cause = cause;
  }
}

export class ThreadListError extends Error {
  readonly _tag = 'ThreadListError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'ThreadListError';
    this.cause = cause;
  }
}

export class ConcurrencyError extends Error {
  readonly _tag = 'ConcurrencyError';
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = 'ConcurrencyError';
    this.cause = cause;
  }
}

// Union type for all possible errors
export type TopicGenerationErrors =
  | StorageError
  | LabelRetrievalError
  | TopicGenerationError
  | LabelCreationError
  | BroadcastError;

export type ThreadSyncErrors =
  | ThreadSyncError
  | DriverUnavailableError
  | ThreadDataError
  | DateNormalizationError;

export type FolderSyncErrors =
  | FolderSyncError
  | DriverUnavailableError
  | ThreadListError
  | ConcurrencyError;

// Success cases and result types
export interface TopicGenerationResult {
  topics: UserTopic[];
  cacheHit: boolean;
  cacheAge?: number;
  subjectsAnalyzed: number;
  existingLabelsCount: number;
  labelsCreated: number;
  broadcastSent: boolean;
}

export interface ThreadSyncResult {
  success: boolean;
  threadId: string;
  threadData?: IGetThreadResponse;
  reason?: string;
  normalizedReceivedOn?: string;
  broadcastSent: boolean;
}

export interface FolderSyncResult {
  synced: number;
  message: string;
  folder: string;
  pagesProcessed: number;
  totalThreads: number;
  successfulSyncs: number;
  failedSyncs: number;
  broadcastSent: boolean;
}

export interface CachedTopics {
  topics: UserTopic[];
  timestamp: number;
}

// Requirements interface
export interface TopicGenerationRequirements {
  readonly storage: DurableObjectStorage;
  readonly agent?: DurableObjectStub<ZeroAgent>;
  readonly connectionId: string;
}

export interface ThreadSyncRequirements {
  readonly driver: MailManager;
  readonly agent?: DurableObjectStub<ZeroAgent>;
  readonly connectionId: string;
}

export interface FolderSyncRequirements {
  readonly driver: MailManager;
  readonly agent?: DurableObjectStub<ZeroAgent>;
  readonly connectionId: string;
}

// Constants
export const TOPIC_CACHE_TTL = 24 * 60 * 60 * 1000; // 24 hours
export const TOPIC_CACHE_KEY = 'user_topics';

// Type aliases for better readability
export type TopicGenerationEffect = Effect.Effect<
  TopicGenerationResult,
  TopicGenerationErrors,
  TopicGenerationRequirements
>;
export type TopicGenerationSuccess = TopicGenerationResult;
export type TopicGenerationFailure = TopicGenerationErrors;

export type ThreadSyncEffect = Effect.Effect<
  ThreadSyncResult,
  ThreadSyncErrors,
  ThreadSyncRequirements
>;
export type ThreadSyncSuccess = ThreadSyncResult;
export type ThreadSyncFailure = ThreadSyncErrors;

export type FolderSyncEffect = Effect.Effect<
  FolderSyncResult,
  FolderSyncErrors,
  FolderSyncRequirements
>;
export type FolderSyncSuccess = FolderSyncResult;
export type FolderSyncFailure = FolderSyncErrors;

/** Concurrent AI thread runs per mailbox, and how long one may run before redispatch. */
const AI_RUN_CAPACITY = 4;
const SYNC_PROGRESS_INTERVAL_MS = 10_000;
const AI_RUN_LEASE_MS = 10 * 60000;

/** IMAP push: one alarm-driven session, IDLE slices within it, and the activity window. */
const IMAP_IDLE_SESSION_MS = 10 * 60_000;
const IMAP_IDLE_SLICE_MS = 2 * 60_000;
const IMAP_IDLE_DEBOUNCE_MS = 300;
const IMAP_ACTIVE_WINDOW_MS = 15 * 60_000;
const IMAP_PRESENCE_TTL_MS = 6 * 60 * 60_000;
const IMAP_PRESENCE_KEY = 'imap_client_presence';
const IMAP_IDLE_UNSUPPORTED_KEY = 'imap_idle_unsupported';
const IMAP_IDLE_BACKOFF_KEY = 'imap_idle_backoff_until';

/** Addresses that send mail nobody replies to (SQLite GLOB patterns, lower case). */
const AUTOMATED_SENDERS = [
  'no-reply*@*',
  'noreply*@*',
  'do-not-reply*@*',
  'donotreply*@*',
  'notification*@*',
  'mailer-daemon@*',
  'postmaster@*',
  'bounce*@*',
];

/** Where the mailbox keeps the signature chosen for a draft: providers have no place for it. */
// shortcut: a draft deleted in the provider's own app leaves its key behind, a few bytes each; clean
// them up from listDrafts if a mailbox ever keeps thousands.
const draftSignature = (draftId: string) => `draft-signature:${draftId}`;

/** How long the mailbox's own addresses are trusted before the provider is asked again. */
const ALIASES_MAX_AGE_MS = 10 * 60_000;
/** Mail due this soon gets a timer as well as the alarm, which can wait behind other work. */
const OUTBOX_TIMER_MS = 60_000;
/** A removed mailbox's wipe waits for work under way; a failed one tries again after this. */
const WIPE_AFTER_SECONDS = 5 * 60;
const WIPE_RETRY_SECONDS = 10 * 60;

@Migratable({
  migrations: {
    1: [
      `CREATE TABLE IF NOT EXISTS tenants (
        id TEXT PRIMARY KEY
      )`,
    ],
    2: [
      `CREATE TABLE IF NOT EXISTS threads (
            id TEXT PRIMARY KEY,
            created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
            thread_id TEXT NOT NULL,
            provider_id TEXT NOT NULL,
            latest_sender TEXT,
            latest_received_on TEXT,
            latest_subject TEXT,
            latest_label_ids TEXT,
            categories TEXT
        );`,
    ],
    // Body-free list-row snapshot (see StoredThreadSummary); NULL until the thread is next stored.
    3: [
      `ALTER TABLE threads ADD COLUMN summary_json TEXT`,
      // Lookups by thread_id (getThreadFromDB, list summaries) and the list's ORDER BY.
      `CREATE INDEX IF NOT EXISTS threads_thread_id ON threads(thread_id)`,
      `CREATE INDEX IF NOT EXISTS threads_latest_received_on ON threads(latest_received_on)`,
    ],
    // Bumped on any change to threads, so whole-table counts are redone only after one.
    4: [
      `CREATE TABLE IF NOT EXISTS threads_revision (id INTEGER PRIMARY KEY, revision INTEGER NOT NULL)`,
      `INSERT OR IGNORE INTO threads_revision VALUES (1, 0)`,
      ...['INSERT', 'UPDATE', 'DELETE'].map(
        (event) =>
          `CREATE TRIGGER IF NOT EXISTS threads_revision_${event.toLowerCase()} AFTER ${event} ON threads
          BEGIN UPDATE threads_revision SET revision = revision + 1 WHERE id = 1; END`,
      ),
    ],
  },
})
@Queryable()
export class ZeroDriver extends Agent<ZeroEnv> {
  transfer = new Transfer(this);
  private foldersInSync: Map<string, boolean> = new Map();
  private syncThreadsInProgress: Map<string, boolean> = new Map();
  private driver: MailManager | null = null;
  /** Provider of this mailbox's connection, known once auth is set up. */
  private providerId = 'google';
  private mailType: string | null = null;
  private agent: DurableObjectStub<ZeroAgent> | null = null;
  private unreadFlushInProgress = false;
  private lastSyncProgress: string | undefined;
  private publishedProgress: Awaited<ReturnType<ZeroDriver['readSyncProgress']>> | undefined;
  private lastSyncProgressAt = 0;
  private waiting: { revision: number; own: string; count: number; aliasesAt: number } | undefined;
  private messageLabelStore: MailLabelStore | undefined;
  private mailboxHistoryStore: MailHistoryStore | undefined;
  private mailboxCountStore: MailCountStore | undefined;
  private mailboxSearchStore: MailSearchStore | undefined;
  private mailboxDraftStore: MailDraftStore | undefined;
  private mailboxContactStore: MailContactStore | undefined;
  private mailboxOutbox: Outbox | undefined;
  private mailboxFactQueue: FactQueue | undefined;
  private draining = false;
  private get factQueue() {
    return (this.mailboxFactQueue ??= new FactQueue({
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
    }));
  }
  private get contactStore() {
    if (this.mailboxContactStore) return this.mailboxContactStore;
    const store = new MailContactStore(
      {
        exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
        transaction: (fn) => this.ctx.storage.transactionSync(fn),
      },
      () => this.notPeople(),
    );
    store.initialize();
    return (this.mailboxContactStore = store);
  }
  private mailboxWork: Promise<void> = Promise.resolve();
  private mailboxCleanupStore: MailCleanupStore | undefined;
  private get cleanupStore() {
    if (this.mailboxCleanupStore) return this.mailboxCleanupStore;
    const store = new MailCleanupStore({
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
    });
    store.initialize();
    return (this.mailboxCleanupStore = store);
  }
  private get historyStore() {
    if (this.mailboxHistoryStore) return this.mailboxHistoryStore;
    const store = new MailHistoryStore({
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
    });
    store.initialize();
    this.mailboxHistoryStore = store;
    return store;
  }

  private async withMailboxWork<T>(work: () => Promise<T>): Promise<T> {
    const previous = this.mailboxWork;
    let release!: () => void;
    this.mailboxWork = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await work();
    } finally {
      release();
    }
  }
  private get labelStore() {
    if (this.messageLabelStore) return this.messageLabelStore;
    const store = new MailLabelStore({
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
    });
    store.initialize();
    this.messageLabelStore = store;
    return store;
  }
  private get countStore() {
    if (this.mailboxCountStore) return this.mailboxCountStore;
    // Coverage checks depend on both durable stores having their tables ready.
    void this.labelStore;
    void this.historyStore;
    const store = new MailCountStore({
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
    });
    store.initialize();
    this.mailboxCountStore = store;
    return store;
  }
  private get searchStore() {
    if (this.mailboxSearchStore) return this.mailboxSearchStore;
    const store = new MailSearchStore({
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
    });
    store.initialize();
    this.mailboxSearchStore = store;
    return store;
  }

  private invalidateSearches() {
    if (this.driver?.batchModifyMessageLabels) this.searchStore.invalidate();
  }
  private get draftStore() {
    if (this.mailboxDraftStore) return this.mailboxDraftStore;
    const store = new MailDraftStore({
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
    });
    store.initialize();
    this.mailboxDraftStore = store;
    return store;
  }

  private invalidateDrafts() {
    if (this.driver?.batchModifyMessageLabels) this.draftStore.invalidate();
  }

  private draftHistoryStamp() {
    const state = this.historyStore.state();
    return JSON.stringify([state.cursor, state.requested, state.snapshot_baseline]);
  }
  constructor(ctx: DurableObjectState, env: ZeroEnv) {
    super(ctx, env);
    ctx.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS mailbox_identity (id INTEGER PRIMARY KEY, name TEXT NOT NULL)',
    );
    if (shouldDropTables) this.dropTables();
  }

  private alarmNamed = false;

  // The runtime names an object by its idFromName, but alarms set before 2026-03-15 carry no
  // name; the stored identity names those (https://developers.cloudflare.com/changelog/post/2026-03-15-durable-object-id-name/).
  override get name(): string {
    const row = this.ctx.storage.sql
      .exec<{ name: string }>('SELECT name FROM mailbox_identity WHERE id = 1')
      .toArray()[0];
    return row?.name ?? super.name;
  }

  /** Stores the mailbox's identity once; it can never change. */
  async rememberName(name: string) {
    if (!name) throw new Error('A mailbox name is required');
    const existing = this.ctx.storage.sql
      .exec<{ name: string }>('SELECT name FROM mailbox_identity WHERE id = 1')
      .toArray()[0];
    if (existing && existing.name !== name) throw new Error('Mailbox identity cannot change');
    this.ctx.storage.sql.exec('INSERT OR IGNORE INTO mailbox_identity VALUES (1, ?)', name);
    // An alarm set before 2026-03-15 (or by a handler such an alarm ran) has no name; setting it
    // again from this named call names it (https://developers.cloudflare.com/durable-objects/api/id/).
    if (this.alarmNamed || !this.ctx.id.name) return;
    this.alarmNamed = true;
    const at = await this.ctx.storage.getAlarm();
    if (at !== null) await this.ctx.storage.setAlarm(at);
  }

  async onStart() {
    // Mail waiting to go must not keep the mailbox itself from starting.
    try {
      await this.outboxStore.wake();
    } catch (error) {
      logError('outbox wake', error, undefined, { id: this.name });
    }
    if (this.cleanupStore.state()?.phase !== 'done' && this.cleanupStore.state())
      await this.ensureSpamRecovery();
    if (this.labelStore.nextAttempt() !== undefined) await this.ensureUnreadRecovery();
    if (
      this.name &&
      this.name !== 'general' &&
      !this.name.includes('aggregate') &&
      (await this.ctx.storage.get('mail_history_enabled'))
    ) {
      const offset = [...this.name].reduce(
        (hash, char) => (hash * 31 + char.charCodeAt(0)) % 60000,
        0,
      );
      this.historyStore.staggerRecovery(Date.now(), offset);
      await this.ensureHistoryRecovery();
    }
  }

  private async ensureHistoryRecovery() {
    await this.ctx.storage.put('mail_history_enabled', true);
    if (
      !this.getSchedules().some(
        (schedule) => schedule.callback === 'runMailboxHistory' && schedule.type === 'cron',
      )
    ) {
      await this.schedule('* * * * *', 'runMailboxHistory');
    }
  }

  private async scheduleHistorySoon() {
    await this.scheduleHistoryAt(Date.now() + 2000);
  }

  private async scheduleHistoryAt(time: number) {
    const future = this.getSchedules().filter(
      (schedule) =>
        schedule.callback === 'runMailboxHistory' &&
        schedule.type !== 'cron' &&
        schedule.time * 1000 > Date.now(),
    );
    if (future.some((schedule) => schedule.type !== 'cron' && schedule.time * 1000 <= time + 1000))
      return;
    await this.schedule(new Date(time), 'runMailboxHistory');
    for (const schedule of future) await this.cancelSchedule(schedule.id);
  }

  async signalMailboxHistory() {
    await this.ensureHistoryRecovery();
    this.historyStore.signal(Date.now());
    await this.scheduleHistorySoon();
    return { accepted: true };
  }

  /**
   * Dispatches owed AI thread workflow runs (summary, labels, auto-draft, vectors)
   * for threads that received new mail. The runner checks the holder's plan
   * (aiWorkflows). Runs are leased, not awaited: the workflow calls back into
   * this DO (getThread, label writes) and must not wait on the mailbox work gate. A
   * lost run (eviction, crash) is re-dispatched when its lease expires.
   */
  private dispatchDueAiRuns() {
    const connectionId = this.name;
    const store = this.historyStore;
    for (const run of store.leaseAiRuns(Date.now(), AI_RUN_CAPACITY, AI_RUN_LEASE_MS)) {
      const runner = this.env.WORKFLOW_RUNNER.get(
        this.env.WORKFLOW_RUNNER.idFromName(`${connectionId}:${run.threadId}`),
      );
      void runner
        .runLiveThreadWorkflow(
          { connectionId, threadId: run.threadId, providerId: this.providerId },
          `${connectionId}:${run.threadId}:${run.version}`,
          { skipDraft: run.draftDone },
        )
        .then(
          (result) => {
            if (result.status === 'retry')
              store.failAiRun(run.threadId, run.version, Date.now(), result.draftAttempted);
            else store.completeAiRun(run.threadId, run.version);
          },
          (error: unknown) => {
            console.error('[thread-workflow] run failed', {
              connectionId,
              threadId: run.threadId,
              error: error instanceof Error ? error.message : String(error),
            });
            store.failAiRun(run.threadId, run.version, Date.now(), false);
          },
        )
        .then(() =>
          // IMAP has no history tick to pick up retries or freed capacity.
          this.driver?.syncMailbox ? this.scheduleImapAiDispatchSoon() : this.scheduleHistorySoon(),
        )
        .catch((error: unknown) =>
          console.error('[thread-workflow] settle failed', {
            connectionId,
            threadId: run.threadId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }
  }

  private removeStoredThread(threadId: string) {
    this.historyStore.removeAiRun(threadId);
    this.labelStore.removeThread(threadId);
    this.ctx.storage.sql.exec('DELETE FROM threads WHERE thread_id = ?', threadId);
    this.historyStore.enqueue(threadId, 'delete');
  }

  async mailboxSyncStatus() {
    return this.historyStore.state();
  }

  /** Reading it goes through every waiting import, so all open windows share the one published. */
  async syncProgress() {
    const recent = Date.now() - this.lastSyncProgressAt < SYNC_PROGRESS_INTERVAL_MS;
    return recent && this.publishedProgress && this.historyStore.hasJobs()
      ? this.publishedProgress
      : this.readSyncProgress();
  }

  private async readSyncProgress() {
    if (this.driver?.syncMailbox) return this.imapSyncProgress();
    const state = this.historyStore.state();
    const jobs = this.historyStore.progress();
    const labels = this.labelStore.status();
    const imports = this.historyStore.importProgress(this.countStore.threadCount());
    return {
      importedThreads: imports.imported,
      spamCleanup: this.cleanupStore.state() ?? null,
      remainingThreads: imports.remaining,
      backfillResumeAt: jobs.backfillResumeAt,
      pendingImports: jobs.jobs.reduce((sum, row) => sum + Number(row.count), 0),
      blockedImports: jobs.jobs
        .filter((row) => row.blocked)
        .reduce((sum, row) => sum + Number(row.count), 0),
      queuedChanges: labels
        .filter((row) => !row.delivered && !row.blocked)
        .reduce((sum, row) => sum + Number(row.count), 0),
      confirmingChanges: labels
        .filter((row) => row.delivered)
        .reduce((sum, row) => sum + Number(row.count), 0),
      blockedChanges: labels
        .filter((row) => row.blocked)
        .reduce((sum, row) => sum + Number(row.count), 0),
      paused: Boolean(state.blocked),
      refusals: Number(state.refusals),
      reason: state.error ? String(state.error) : null,
      retryAt: state.error
        ? Number(state.next_at)
        : Math.max(0, this.labelStore.nextAttempt() ?? 0, jobs.backfillResumeAt),
      reconciling: Boolean(state.snapshot_baseline) || !state.cursor,
      // Mail kept by another app is read there and never brought in.
      imported: Boolean(state.imported) || !this.driver?.getMailboxHistoryId,
    };
  }

  private async imapSyncProgress() {
    const state = (await this.ctx.storage.get<{
      lastRunAt: number;
      lastError: string | null;
      complete: boolean;
    }>('imap_sync_state')) ?? { lastRunAt: 0, lastError: null, complete: false };
    const remaining = this.driver?.pendingThreadChanges?.(10_000).length ?? 0;
    return {
      importedThreads: await this.getThreadCount(),
      spamCleanup: null,
      remainingThreads: remaining,
      backfillResumeAt: 0,
      pendingImports: remaining,
      blockedImports: 0,
      queuedChanges: 0,
      confirmingChanges: 0,
      blockedChanges: 0,
      paused: false,
      refusals: 0,
      reason: state.lastError,
      retryAt: state.lastError ? state.lastRunAt + 60_000 : 0,
      // A push-only mailbox has nothing to reconcile; its passes only backfill search fields.
      reconciling: !state.complete && !this.driver?.pushOnly,
      imported: Boolean(this.historyStore.state().imported) || Boolean(this.driver?.pushOnly),
    };
  }

  private async publishSyncProgress() {
    // Progress changes on every tick while importing; recomputing it scans the
    // job queue, so broadcast at most once per interval until the queue drains.
    const now = Date.now();
    if (
      now - this.lastSyncProgressAt < SYNC_PROGRESS_INTERVAL_MS &&
      this.historyStore.hasJobs() &&
      !this.historyStore.state().blocked
    )
      return;
    this.lastSyncProgressAt = now;
    const progress = (this.publishedProgress = await this.readSyncProgress());
    const digest = JSON.stringify(progress);
    if (digest !== this.lastSyncProgress) {
      await this.agent?.broadcastChatMessage({ type: OutgoingMessageType.Mail_SyncStatus });
      this.lastSyncProgress = digest;
    }
  }

  private readingName: Promise<unknown> | undefined;

  /** The sender name was changed: a mailbox already open reads it again. */
  async readSenderName() {
    // One at a time, each reading after its own change, so the last one read is the newest.
    const reading = Promise.resolve(this.readingName).then(async () => {
      // One still opening may have read the old name; one not open reads the new when it opens.
      await this.authSetup?.catch(() => undefined);
      if (!this.driver?.setSenderName) return;
      const mailbox = await withFreshDb((db) => namedMailbox(db, this.name));
      this.driver?.setSenderName?.(mailbox?.name ?? '');
    });
    this.readingName = reading.catch(() => undefined);
    return reading;
  }

  async retryMailboxSync() {
    this.publishedProgress = undefined;
    this.lastSyncProgressAt = 0;
    await this.driver?.dispose?.();
    this.driver = null;
    await this.setupAuth();
    // setupAuth reassigns the driver; TS still narrows it to null here.
    if ((this.driver as MailManager | null)?.syncMailbox) {
      // New settings or credentials: re-probe IDLE support and clear any push backoff.
      await this.ctx.storage.delete([IMAP_IDLE_UNSUPPORTED_KEY, IMAP_IDLE_BACKOFF_KEY]);
      await this.ensureImapSync();
      await this.scheduleImapSyncSoon(500);
      return;
    }
    this.historyStore.retry();
    this.cleanupStore.retry();
    if (this.cleanupStore.state() && this.cleanupStore.state()!.phase !== 'done')
      await this.ensureSpamRecovery();
    await this.signalMailboxHistory();
  }

  async recoverMailboxSync() {
    // IMAP mailboxes poll on their own alarm; the wakeup only repairs that schedule.
    if (this.driver?.syncMailbox) return this.ensureImapSync();
    // A cron wakeup repairs schedules without advancing notification revisions,
    // resetting retry state, or polling Gmail ahead of its persisted due time.
    await this.ensureHistoryRecovery();
    const state = this.historyStore.state();
    if (!state.blocked) {
      const due = Math.min(
        Number(state.next_at),
        this.historyStore.jobDue() ?? Infinity,
        this.historyStore.aiDue(Date.now(), AI_RUN_CAPACITY) ?? Infinity,
      );
      await this.scheduleHistoryAt(
        Math.max(Date.now() + 1000, this.historyStore.dispatchAfter(), due),
      );
    }
    if (this.labelStore.nextAttempt() !== undefined) await this.ensureUnreadRecovery();
    if (this.cleanupStore.state() && this.cleanupStore.state()!.phase !== 'done')
      await this.ensureSpamRecovery();
  }

  async runMailboxHistory() {
    return withGmailPriority('sync', () =>
      this.withMailboxWork(async () => {
        const store = this.historyStore;
        try {
          if (!store.beginTick(Date.now())) return;
          if (!this.driver) await this.setupAuth();
          if (!this.driver) {
            store.defer(Date.now(), 0, 'reauth_required', true);
            return;
          }
          if (!this.driver?.getMailboxHistoryId || !this.driver.listMailboxThreadIds) return;
          const retryMs = envInt(this.env.MAILBOX_RETRY_HOURS, 6) * 3_600_000;
          if (store.retryDue(Date.now(), retryMs)) store.retry();
          const state = store.state();
          const now = Date.now();
          if (
            !state.blocked &&
            (Number(state.next_at) <= now ||
              (state.snapshot_baseline && !state.error) ||
              (Number(state.requested) > Number(state.processed) && !state.error))
          ) {
            const revision = Number(state.requested);
            try {
              if (!state.cursor && !state.snapshot_baseline) {
                store.beginSnapshot(await this.driver.getMailboxHistoryId());
              }
              const current = store.state();
              if (current.snapshot_baseline) {
                if (current.snapshot_page !== '__complete__') {
                  const page = await withGmailPriority('backfill', () =>
                    this.driver!.listMailboxThreadIds!(
                      current.snapshot_page ? String(current.snapshot_page) : undefined,
                    ),
                  );
                  store.snapshotPage(page.ids, page.nextPageToken);
                }
                if (store.state().snapshot_page === '__complete__') {
                  store.finishSnapshot(now, (id) => store.enqueue(id, 'verify'));
                }
              } else {
                const result = await this.driver.listHistory<gmail_v1.Schema$History>(
                  String(current.cursor),
                );
                const touched = new Set<string>();
                for (const history of result.history) {
                  for (const change of [
                    ...(history.labelsAdded ?? []),
                    ...(history.labelsRemoved ?? []),
                    ...(history.messagesDeleted ?? []),
                  ]) {
                    if (change.message?.threadId)
                      await this.hydrateMessageLabels(change.message.threadId);
                  }
                }
                store.commit(result.historyId, revision, now, () => {
                  if (this.env.DISABLE_WORKFLOWS !== 'true')
                    for (const threadId of selectAiThreads(result.history))
                      store.markAiPending(threadId);
                  for (const history of result.history) {
                    for (const entry of history.messagesAdded ?? []) {
                      if (entry.message?.threadId) store.enqueue(entry.message.threadId);
                    }
                    for (const [changes, addition] of [
                      [history.labelsAdded, true],
                      [history.labelsRemoved, false],
                    ] as const) {
                      for (const change of changes ?? []) {
                        if (!change.message?.id || !change.message.threadId) continue;
                        const id = this.labelStore.applyProviderLabels(
                          change.message.id,
                          addition ? (change.labelIds ?? []) : [],
                          addition ? [] : (change.labelIds ?? []),
                          history.id ?? undefined,
                        );
                        if (id) touched.add(id);
                        else if (!this.labelStore.isDeleted(change.message.id))
                          store.enqueue(change.message.threadId);
                      }
                    }
                    for (const entry of history.messagesDeleted ?? []) {
                      if (!entry.message?.id) continue;
                      const id = this.labelStore.deleteMessage(entry.message.id);
                      if (id) {
                        touched.add(id);
                        store.enqueue(id);
                      } else if (entry.message.threadId)
                        store.enqueue(entry.message.threadId, 'verify');
                    }
                  }
                  for (const id of touched) {
                    const rows = this.ctx.storage.sql
                      .exec(
                        'SELECT message_id FROM mail_message_labels WHERE thread_id = ? LIMIT 1',
                        id,
                      )
                      .toArray();
                    this.refreshThreadLabels(id);
                    if (!rows.length) store.enqueue(id, 'verify');
                    store.notify(id);
                  }
                });
              }
            } catch (error) {
              const original = unwrapGmailError(error);
              const status = Number(
                (original as { code?: number; response?: { status?: number } })?.response?.status ??
                  (original as { code?: number })?.code,
              );
              if (status === 404 || (store.state().snapshot_baseline && status === 400)) {
                store.beginSnapshot(await this.driver.getMailboxHistoryId());
              } else {
                const failure = gmailDeliveryFailure(original, Number(state.attempts));
                store.defer(
                  now,
                  failure.delayMs,
                  failure.reason,
                  failure.blocked,
                  failure.reason !== 'quota_deferred',
                );
                if (failure.reason === 'rate_limited') {
                  store.delayDispatch(now + failure.delayMs);
                  this.labelStore.delayDispatch(now + failure.delayMs);
                }
                console.error('[mailbox-history]', {
                  reason: failure.reason,
                  blocked: failure.blocked,
                });
              }
            }
          }
          for (const notification of store.notifications(Date.now())) {
            try {
              await this.agent?.broadcastChatMessage({
                type: OutgoingMessageType.Mail_Get,
                threadId: String(notification.thread_id),
              });
              store.acknowledgeNotification(
                String(notification.thread_id),
                String(notification.version),
              );
            } catch {
              store.deferNotification(
                String(notification.thread_id),
                String(notification.version),
                Date.now() + 5000,
              );
            }
          }
          const job = store.state().blocked ? undefined : store.job(Date.now());
          if (job) {
            try {
              if (job.kind === 'delete')
                await this.env.THREADS_BUCKET.delete(this.getThreadKey(String(job.thread_id)));
              else if (job.kind === 'notify')
                await this.agent?.broadcastChatMessage({
                  type: OutgoingMessageType.Mail_Get,
                  threadId: String(job.thread_id),
                });
              else {
                const result = await withGmailPriority(
                  job.kind === 'backfill' ? 'backfill' : 'sync',
                  () =>
                    this.importThread({
                      threadId: String(job.thread_id),
                      durable: true,
                    }),
                );
                if (!result.success && result.reason === 'No latest message') {
                  this.ctx.storage.transactionSync(() =>
                    this.removeStoredThread(String(job.thread_id)),
                  );
                } else if (!result.success)
                  throw new Error(result.reason ?? 'Thread import failed');
                else store.markAiReady(String(job.thread_id));
              }
              if (job.kind === 'delete')
                await this.agent?.broadcastChatMessage({
                  type: OutgoingMessageType.Mail_Get,
                  threadId: String(job.thread_id),
                });
              store.acknowledgeJob(String(job.thread_id), String(job.version));
            } catch (error) {
              const original = unwrapGmailError(error);
              const status = Number(
                (original as { code?: number; response?: { status?: number } })?.response?.status ??
                  (original as { code?: number })?.code,
              );
              if (status === 404)
                this.ctx.storage.transactionSync(() =>
                  this.removeStoredThread(String(job.thread_id)),
                );
              else {
                const failure = gmailDeliveryFailure(original, Number(job.attempts));
                const putOff = original instanceof GmailQuotaDeferredError && !original.partway;
                // An old email put off before any of it was read keeps its place: the pause below
                // holds them all until it fits. New mail has no pause, so it waits on its own.
                if (!putOff || job.kind !== 'backfill')
                  store.deferJob(
                    String(job.thread_id),
                    String(job.version),
                    Date.now() + failure.delayMs,
                    failure.blocked,
                    !putOff,
                  );
                if (failure.reason === 'quota_deferred' && job.kind === 'backfill')
                  store.pauseBackfill(Date.now() + failure.delayMs);
                if (failure.reason === 'rate_limited' || failure.reason === 'reauth_required') {
                  store.defer(Date.now(), failure.delayMs, failure.reason, failure.blocked);
                  store.delayDispatch(Date.now() + failure.delayMs);
                  this.labelStore.delayDispatch(Date.now() + failure.delayMs);
                }
              }
            }
          }
          this.dispatchDueAiRuns();
          if (!store.state().blocked) {
            const pendingCounts = this.countStore.pendingRefresh();
            if (pendingCounts && !pendingCounts.ready && pendingCounts.due <= Date.now()) {
              try {
                await this.count();
              } catch (error) {
                console.warn('[mailbox-counts] deferred refresh failed', unwrapGmailError(error));
              }
            }
            if (this.countStore.pendingRefresh()?.ready && this.agent) {
              try {
                await this.agent.broadcastChatMessage({ type: OutgoingMessageType.Mail_Count });
                this.countStore.acknowledgeRefreshNotification();
              } catch (error) {
                console.warn('[mailbox-counts] notification failed', error);
              }
            }
            await this.renewMailboxWatch();
          }
        } catch (error) {
          console.warn('[mailbox-sync] tick failed', unwrapGmailError(error));
          const failure = gmailDeliveryFailure(error, Number(store.state().attempts));
          store.defer(
            Date.now(),
            failure.delayMs,
            failure.reason,
            failure.blocked,
            failure.reason !== 'quota_deferred',
          );
        } finally {
          store.finishImport();
          const state = store.state();
          await this.publishSyncProgress();
          const pendingCounts = this.countStore.pendingRefresh();
          const due = state.blocked
            ? undefined
            : Math.min(
                store.jobDue() ?? Infinity,
                store.aiDue(Date.now(), AI_RUN_CAPACITY) ?? Infinity,
                pendingCounts
                  ? pendingCounts.ready
                    ? Date.now() + 1000
                    : pendingCounts.due
                  : Infinity,
              );
          const dirty = Number(state.requested) > Number(state.processed);
          const active = Date.now() - Number(state.active_at) < 15 * 60000;
          const pollDelay = active ? 60000 : 15 * 60000;
          const next = state.blocked
            ? Date.now() + pollDelay
            : (state.snapshot_baseline && !state.error) || (dirty && !state.error)
              ? Date.now() + 2000
              : Math.max(Number(state.next_at), Date.now() + (active ? 1000 : pollDelay));
          await this.scheduleHistoryAt(
            Math.max(Date.now() + 1000, store.dispatchAfter(), Math.min(next, due ?? Infinity)),
          );
        }
      }),
    );
  }

  private async renewMailboxWatch() {
    const serviceAccountJson = this.env.GOOGLE_SERVICE_ACCOUNT || this.env.GOOGLE_S_ACCOUNT;
    if (!this.driver?.watchMailbox || !serviceAccountJson || serviceAccountJson === '{}') return;
    const serviceAccount = JSON.parse(serviceAccountJson) as { project_id: string };
    const lastProject = await this.ctx.storage.get<string>('mail_watch_project');
    if (lastProject !== serviceAccount.project_id) {
      await this.ctx.storage.put('mail_watch_project', serviceAccount.project_id);
      await this.ctx.storage.delete('mail_watch_renew_at');
    }
    const nextRenewal = await this.ctx.storage.get<number>('mail_watch_renew_at');
    if (nextRenewal && nextRenewal > Date.now()) return;
    const age = await this.env.gmail_sub_age.get(`${this.name}__google`);
    if (!age && !this.env.GMAIL_PUSH_URL) {
      // Topic/subscription provisioning remains in subscribe_queue.
      await this.ctx.storage.put('mail_watch_renew_at', Date.now() + 3600000);
      return;
    }
    try {
      const result = await this.driver.watchMailbox(
        `projects/${serviceAccount.project_id}/topics/notifications__${this.name}`,
      );
      await this.ctx.storage.put(
        'mail_watch_renew_at',
        Math.min(Date.now() + 86400000, result.expiration - 3600000),
      );
      await this.env.gmail_sub_age.put(`${this.name}__google`, new Date().toISOString());
    } catch {
      await this.ctx.storage.put('mail_watch_renew_at', Date.now() + 3600000);
      console.error('[mailbox-watch] renewal failed', { connectionId: this.name });
    }
  }

  private async ensureUnreadRecovery() {
    if (
      !this.getSchedules().some(
        (schedule) => schedule.callback === 'flushUnreadOutbox' && schedule.type === 'cron',
      )
    ) {
      await this.schedule('* * * * *', 'flushUnreadOutbox');
    }
  }

  getDatabaseSize() {
    return this.ctx.storage.sql.databaseSize;
  }

  getAllSubjects() {
    const subjects = this.sql`
      SELECT latest_subject FROM threads
      WHERE EXISTS (
        SELECT 1 FROM json_each(latest_label_ids) WHERE value = 'INBOX'
      );
    `;
    return subjects.map((row) => row.latest_subject) as string[];
  }

  async getUserTopics(): Promise<UserTopic[]> {
    // Create the Effect with proper types - no external requirements needed
    const topicGenerationEffect = Effect.gen(this, function* () {
      console.log(`[getUserTopics] Starting topic generation for connection: ${this.name}`);

      const result: TopicGenerationResult = {
        topics: [],
        cacheHit: false,
        subjectsAnalyzed: 0,
        existingLabelsCount: 0,
        labelsCreated: 0,
        broadcastSent: false,
      };

      // Check storage first
      const stored = yield* Effect.tryPromise(() => this.ctx.storage.get(TOPIC_CACHE_KEY)).pipe(
        Effect.tap(() =>
          Effect.sync(() => console.log(`[getUserTopics] Checking storage for cached topics`)),
        ),
        Effect.catchAll((error) => {
          console.warn(`[getUserTopics] Failed to get cached topics from storage:`, error);
          return Effect.succeed(null);
        }),
      );

      if (stored) {
        // Type guard to ensure stored is a valid CachedTopics object
        const isValidCachedTopics = (data: unknown): data is CachedTopics => {
          return (
            typeof data === 'object' &&
            data !== null &&
            'topics' in data &&
            'timestamp' in data &&
            Array.isArray(data.topics) &&
            typeof data.timestamp === 'number'
          );
        };

        const cachedTopicsResult = yield* Effect.try({
          try: () => {
            if (!isValidCachedTopics(stored)) {
              throw new Error('Invalid cached data format');
            }
            return stored as CachedTopics;
          },
          catch: (error) => new Error(`Invalid cached data: ${error}`),
        }).pipe(
          Effect.catchAll((error) => {
            console.warn(`[getUserTopics] Invalid cached data, regenerating:`, error);
            return Effect.succeed(null);
          }),
        );

        if (cachedTopicsResult) {
          const cacheAge = Date.now() - cachedTopicsResult.timestamp;

          if (cacheAge < TOPIC_CACHE_TTL) {
            console.log(
              `[getUserTopics] Using cached topics (age: ${Math.round(cacheAge / 1000 / 60)} minutes)`,
            );
            result.topics = cachedTopicsResult.topics;
            result.cacheHit = true;
            result.cacheAge = cacheAge;
            return result;
          } else {
            console.log(
              `[getUserTopics] Cache expired (age: ${Math.round(cacheAge / 1000 / 60)} minutes), regenerating`,
            );
          }
        }
      }

      // Generate new topics
      console.log(`[getUserTopics] Generating new topics`);
      const subjects = this.getAllSubjects();
      result.subjectsAnalyzed = subjects.length;
      console.log(`[getUserTopics] Found ${subjects.length} subjects for analysis`);

      let existingLabels: { name: string; id: string }[] = [];

      const existingLabelsResult = yield* Effect.tryPromise(() => this.getUserLabels()).pipe(
        Effect.tap((labels) =>
          Effect.sync(() => {
            result.existingLabelsCount = labels.length;
            console.log(`[getUserTopics] Retrieved ${labels.length} existing labels`);
          }),
        ),
        Effect.catchAll((error) => {
          console.warn(
            `[getUserTopics] Failed to get existing labels for topic generation:`,
            error,
          );
          return Effect.succeed([]);
        }),
      );

      existingLabels = existingLabelsResult;

      const topics = yield* Effect.tryPromise(async () =>
        generateWhatUserCaresAbout(subjects, await startMailboxAi(this.name), { existingLabels }),
      ).pipe(
        Effect.tap((topics) =>
          Effect.sync(() => {
            result.topics = topics;
            console.log(
              `[getUserTopics] Generated ${topics.length} topics:`,
              topics.map((t) => t.topic),
            );
          }),
        ),
        Effect.catchAll((error) => {
          logError('generate user topics', error, undefined, { id: this.name });
          return Effect.succeed([]);
        }),
      );

      if (topics.length > 0) {
        console.log(`[getUserTopics] Processing ${topics.length} topics`);

        // Ensure labels exist in user account
        yield* Effect.tryPromise(async () => {
          try {
            const existingLabelNames = new Set(
              existingLabels.map((label) => label.name.toLowerCase()),
            );
            let createdCount = 0;

            for (const topic of topics) {
              const topicName = topic.topic.toLowerCase();
              if (!existingLabelNames.has(topicName)) {
                console.log(`[getUserTopics] Creating label for topic: ${topic.topic}`);
                // A tag, not a folder: on IMAP this is a keyword, never a new mailbox.
                await this.createLabel({ name: topic.topic }, { kind: 'tag' });
                createdCount++;
              }
            }
            result.labelsCreated = createdCount;
            console.log(`[getUserTopics] Created ${createdCount} new labels`);
          } catch (error) {
            console.error(`[getUserTopics] Failed to ensure topic labels exist:`, error);
            throw error;
          }
        }).pipe(
          Effect.catchAll((error) => {
            console.error(`[getUserTopics] Error creating labels:`, error);
            return Effect.succeed(undefined);
          }),
        );

        // Store the result
        yield* Effect.tryPromise(() =>
          this.ctx.storage.put(TOPIC_CACHE_KEY, {
            topics,
            timestamp: Date.now(),
          }),
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => console.log(`[getUserTopics] Stored topics in cache`)),
          ),
          Effect.catchAll((error) => {
            console.error(`[getUserTopics] Failed to store topics in cache:`, error);
            return Effect.succeed(undefined);
          }),
        );

        // Broadcast message if agent exists
        if (this.agent) {
          yield* Effect.tryPromise(() =>
            this.agent!.broadcastChatMessage({
              type: OutgoingMessageType.User_Topics,
            }),
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                result.broadcastSent = true;
                console.log(`[getUserTopics] Broadcasted topics update`);
              }),
            ),
            Effect.catchAll((error) => {
              console.warn(`[getUserTopics] Failed to broadcast topics update:`, error);
              return Effect.succeed(undefined);
            }),
          );
        } else {
          console.log(`[getUserTopics] No agent available for broadcasting`);
        }
      } else {
        console.log(`[getUserTopics] No topics generated`);
      }

      console.log(`[getUserTopics] Completed topic generation for connection: ${this.name}`, {
        topicsCount: result.topics.length,
        cacheHit: result.cacheHit,
        subjectsAnalyzed: result.subjectsAnalyzed,
        existingLabelsCount: result.existingLabelsCount,
        labelsCreated: result.labelsCreated,
        broadcastSent: result.broadcastSent,
      });

      return result;
    });

    // Run the Effect and extract just the topics for backward compatibility
    return Effect.runPromise(
      topicGenerationEffect.pipe(
        Effect.map((result) => result.topics),
        Effect.catchAll((error) => {
          console.error(`[getUserTopics] Critical error in getUserTopics:`, error);
          return Effect.succeed([]);
        }),
      ),
    );
  }

  async setMetaData(connectionId: string, initializeSocket = true) {
    await this.rememberName(connectionId);
    if (initializeSocket) {
      this.agent ??= await getZeroSocketAgent(connectionId);
    } else {
      // Cached reads need only SQLite/R2. Restore provider auth and sync in the
      // background so a cold mailbox can paint without waiting on another DO/Postgres.
      this.ctx.waitUntil(
        this.setupAuth().catch((error) => console.warn('[mailbox] Background setup failed', error)),
      );
    }
    return new DriverRpcDO(this, connectionId);
  }

  async markAsRead(threadIds: string[]) {
    return this.setThreadsUnread(threadIds, false);
  }

  async markAsUnread(threadIds: string[]) {
    return this.setThreadsUnread(threadIds, true);
  }

  async normalizeIds(ids: string[]) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    return this.driver.normalizeIds(ids);
  }

  async sendDraft(id: string, data: IOutgoingMessage) {
    return orRefusal(
      this.outboxStore
        .sendDraft(id, () => this.sendNow(data, id))
        .catch((error: unknown) => this.outboxStore.waitFor(error, data, id)),
      (reached) => this.outboxStore.keepRest(data, reached, id),
    );
  }

  /** `home`: the mailbox it was written in, when that is another one; what is left of it goes there. */
  async create(data: IOutgoingMessage, home?: string) {
    return orRefusal(
      this.sendNow(data, null).catch((error: unknown) =>
        this.outboxStore.waitFor(error, data, null),
      ),
      (reached) => this.outboxStore.keepRest(data, reached, null, home),
    );
  }

  /** Hands an email to the provider, from its draft when it has one. */
  private async sendNow(data: IOutgoingMessage, draftId: string | null, held?: SendTry) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    // Who sends a draft without naming a signature (the assistant) keeps the one chosen for it.
    const signatureId =
      data.signatureId === undefined && draftId
        ? await this.ctx.storage.get<string | null>(draftSignature(draftId))
        : data.signatureId;
    const mail = await signed(this.name, { ...data, signatureId });
    // An unsubscribe link is one person's own.
    const { providerId, mailType } = this;
    let oneEach = false;
    try {
      oneEach = !mail.writtenByApp && mailTypeOf({ providerId, mailType }).unsubscribeLink;
    } catch (error) {
      notStarted('Could not tell the mail type')(error);
    }
    const result: { id?: string | null; threadId?: string | null } | void = await (oneEach
      ? sendCopies(
          this.driver,
          mail,
          draftId,
          (people) => marketingTerms(this.name, people),
          findMailProvider(providerId)?.capabilities.largestEmailMB ?? null,
          held,
          this.connectedMarketing?.pass(held),
        )
      : draftId
        ? this.driver.sendDraft(draftId, mail)
        : this.driver.create(mail));
    try {
      if (draftId) {
        this.invalidateDrafts();
        await this.ctx.storage.delete(draftSignature(draftId));
      }
      this.invalidateSearches();
      await this.afterImapMutation();
    } catch (error) {
      // It went: nothing after that may report a failed send.
      logError('after send', error, undefined, { level: 'warn' });
    }
    return result;
  }

  /** Null unless the mailbox sends marketing email that is paced and limited here. */
  private get connectedMarketing() {
    const { providerId, mailType, name, mailboxStorage } = this;
    return ConnectedMarketing.of(
      { providerId, mailType },
      name,
      mailboxStorage,
      () => this.outboxStore,
    );
  }

  /** Mail waiting to go: an undo's few seconds, or a time the person picked (lib/outbox). */
  private get outboxStore(): Outbox {
    const prefix = `${this.name}/outbox/`;
    const key = (id: string) => `${prefix}${id}.json`;
    return (this.mailboxOutbox ??= new Outbox({
      storage: this.mailboxStorage,
      mail: {
        put: (id, mail) => this.env.THREADS_BUCKET.put(key(id), mail),
        get: async (id) => (await (await this.env.THREADS_BUCKET.get(key(id)))?.text()) ?? null,
        delete: (id) => this.env.THREADS_BUCKET.delete(key(id)),
        list: async () => {
          // shortcut: one page (1000) per cleanup, page through when a mailbox leaves more behind.
          const { objects } = await this.env.THREADS_BUCKET.list({ prefix });
          return objects.map((o) => ({
            id: o.key.slice(prefix.length, -'.json'.length),
            at: o.uploaded.getTime(),
          }));
        },
      },
      owner: () =>
        withFreshDb(async (db) => {
          const [row] = await db
            .select({ mailbox: connection, settings: userSettings.settings })
            .from(connection)
            .leftJoin(userSettings, eq(userSettings.userId, connection.userId))
            .where(eq(connection.id, this.name));
          if (!row) return null;
          const { undoSeconds } = userSettingsSchema
            .pick({ undoSeconds: true })
            .parse(row.settings ?? {});
          const { mailbox } = row;
          return { userId: mailbox.userId, undoSeconds, connected: isConnectionActive(mailbox) };
        }),
      open: async () => {
        if (!this.driver)
          await this.setupAuth().catch((error: unknown) => {
            if (Object(error).code !== 401) throw error;
            const fate = { is: 'notSent', reason: 'reconnect' } as const;
            throw new MailSendError('The mailbox must be reconnected', '401', fate);
          });
        if (!this.driver) throw new Error('No driver available');
      },
      send: (mail, draftId, held) => this.sendNow(mail, draftId, held),
      // A driver without `hasDraft` refuses to send a missing draft itself. Not signed in: unknown.
      hasDraft: async (id) =>
        this.driver ? (this.driver.hasDraft ? this.driver.hasDraft(id) : true) : null,
      keepClaim: async ({ mailboxId, draftId, send }) =>
        (await getZeroAgent(mailboxId, { initializeAuth: false })).outbox(
          'keepClaim',
          draftId,
          send,
        ),
      releaseClaim: async ({ mailboxId, draftId, send }) =>
        (await getZeroAgent(mailboxId, { initializeAuth: false })).outbox(
          'releaseDraft',
          draftId,
          send,
        ),
      draftMessage: async (id, threadId) =>
        (await this.driver?.listThreadDrafts(threadId))?.find((d) => d.draftId === id)?.messageId ??
        null,
      saveDraft: async (draft, home) => {
        if (home) {
          // Its thread is this mailbox's own.
          const agent = await getZeroAgent(home);
          return notHeld(await agent.createDraft({ ...draft, threadId: null })).id ?? null;
        }
        if (!this.driver) await this.setupAuth();
        const saved = await this.saveDraft(draft).catch((error: unknown) => {
          if (!draft.id) throw error;
          // Deleted elsewhere, most likely. At worst this makes a second copy, never none.
          return this.saveDraft({ ...draft, id: null });
        });
        return saved.id ?? null;
      },
      usage: async () => {
        const usage = await this.sendingStatus();
        // Past the day's limit it waits, so only the month refuses it.
        return usage && this.connectedMarketing?.waits ? { ...usage, dailyLimit: Infinity } : usage;
      },
      sent: (mail) => this.ctx.waitUntil(this.learnFromSent(mail)),
      wake: async (time) => {
        // The alarm can wait behind other work of the mailbox; an undo's few seconds can't.
        if (time - Date.now() <= OUTBOX_TIMER_MS)
          setTimeout(() => this.ctx.waitUntil(this.runOutbox()), Math.max(0, time - Date.now()));
        await scheduleMailContinuation(
          this.getSchedules(),
          'runOutbox',
          time,
          Date.now(),
          (date) => this.schedule(date, 'runOutbox'),
          (id) => this.cancelSchedule(id),
        );
      },
    }));
  }

  private async learnFromSent({ message }: IOutgoingMessage) {
    try {
      const mailbox = await withFreshDb((db) =>
        db.query.connection.findFirst({ where: eq(connection.id, this.name) }),
      );
      if (mailbox) await learnWritingStyle(mailbox, message);
    } catch (error) {
      // The email went; only its style isn't learned.
      logError('learn writing style', error, undefined, { id: this.name, level: 'warn' });
    }
  }

  async runOutbox() {
    await this.outboxStore.run();
  }

  async outbox<K extends keyof OutboxCalls>(
    method: K,
    ...args: Parameters<OutboxCalls[K]>
  ): Promise<Awaited<ReturnType<OutboxCalls[K]>>> {
    const calls: OutboxCalls = this.outboxStore;
    return await calls[method](...args);
  }

  async delete(id: string) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const result = await this.driver.delete(id);
    this.invalidateDrafts();
    this.invalidateSearches();
    await this.afterImapMutation();
    return result;
  }

  async deleteAllSpam() {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    if (!this.driver.batchModifyMessageLabels) {
      const result = await this.driver.deleteAllSpam();
      this.invalidateSearches();
      return result;
    }
    await this.ensureSpamRecovery();
    const job = this.cleanupStore.admit();
    await this.scheduleSpamAt(Date.now() + 1000);
    return {
      success: true,
      message: 'Spam cleanup queued',
      count: Number(job.admitted),
      queued: true,
    };
  }

  private async ensureSpamRecovery() {
    await this.ensureUnreadRecovery();
    await this.ensureHistoryRecovery();
    if (!this.getSchedules().some((s) => s.callback === 'runSpamCleanup' && s.type === 'cron'))
      await this.schedule('* * * * *', 'runSpamCleanup');
  }

  private async scheduleSpamAt(time: number) {
    await scheduleMailContinuation(
      this.getSchedules(),
      'runSpamCleanup',
      time,
      Date.now(),
      (date) => this.schedule(date, 'runSpamCleanup'),
      (id) => this.cancelSchedule(id),
    );
  }

  async runSpamCleanup() {
    return withGmailPriority('sync', () =>
      this.withMailboxWork(async () => {
        const store = this.cleanupStore;
        const state = store.state();
        if (!state || state.phase === 'done' || state.blocked || Number(state.next_at) > Date.now())
          return;
        try {
          if (!this.driver) await this.setupAuth();
          if (!this.driver?.batchModifyMessageLabels) throw new Error('Gmail driver unavailable');
          if (state.phase === 'discover') {
            const page = await this.driver.list({
              folder: 'spam',
              maxResults: 500,
              pageToken: state.page ? String(state.page) : undefined,
            });
            store.page(
              page.threads.map((t) => t.id),
              page.nextPageToken,
            );
          } else {
            const id = store.target();
            if (!id) store.finish();
            else if (store.superseded(id)) store.acknowledge(id, false);
            else {
              // Refresh provider membership before applying a discovered target.
              const imported = await this.importThread({ threadId: id, durable: true });
              if (!imported.success) throw new Error(imported.reason ?? 'Cleanup import failed');
              // Empty-outbox recovery may have been removed during discovery.
              // Install a persisted wakeup before admitting any cleanup intent.
              await this.ensureUnreadRecovery();
              this.ctx.storage.transactionSync(() => {
                const apply =
                  !store.superseded(id) && this.labelStore.threadLabels(id).includes('SPAM');
                if (apply) {
                  this.labelStore.setThreadLabels(
                    [id],
                    ['TRASH'],
                    ['SPAM', 'INBOX'],
                    Date.now(),
                    () => {
                      this.refreshThreadLabels(id);
                      this.historyStore.notify(id);
                    },
                  );
                  this.invalidateSearches();
                }
                store.acknowledge(id, apply);
              });
              await this.schedule(1, 'flushUnreadOutbox');
            }
          }
        } catch (error) {
          const original = unwrapGmailError(error);
          const status = Number(
            (original as { response?: { status?: number }; code?: number })?.response?.status ??
              (original as { code?: number })?.code,
          );
          const id = store.target();
          if (state.phase === 'deliver' && status === 404 && id) store.acknowledge(id, false);
          else {
            const failure = gmailDeliveryFailure(error, Number(state.attempts));
            store.defer(
              Date.now() + failure.delayMs,
              failure.reason,
              failure.blocked,
              failure.reason !== 'quota_deferred',
            );
          }
        } finally {
          const next = store.state();
          if (next?.phase === 'done') {
            for (const s of this.getSchedules())
              if (s.callback === 'runSpamCleanup') await this.cancelSchedule(s.id);
          } else if (next && !next.blocked)
            await this.scheduleSpamAt(Math.max(Date.now() + 1000, Number(next.next_at)));
        }
      }),
    );
  }

  async getEmailAliases() {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    return await this.driver.getEmailAliases();
  }

  /** AI recall over this mailbox (see mailboxRecall); threads in use are queued for facts. */
  async recall(input: RecallInput): Promise<(ThreadBrief & { excerpt?: string })[]> {
    const { within } = input;
    const remember = (used: ThreadBrief[]) => {
      this.factQueue.mark(used);
      this.ctx.waitUntil(this.drainFacts());
    };
    const briefs = mailboxRecall(
      this.driver,
      input,
      remember,
      within && ((ids) => this.within(ids, within)),
    );
    const driver = this.driver;
    if (!input.excerpts || !driver) return briefs;
    // A reader in another mailbox can't open these threads by id, so the best come with their text.
    const { threads, maxChars } = recallConfig.excerpt;
    const excerpt = async (threadId: string) => {
      const latest = (await driver.get(threadId)).latest;
      const text = await htmlToText(latest?.decodedBody ?? '');
      return text.replace(/\s+/g, ' ').trim().slice(0, maxChars);
    };
    return Promise.all(
      briefs.map(async (brief, rank) =>
        rank < threads
          ? { ...brief, excerpt: await excerpt(brief.threadId).catch(() => undefined) }
          : brief,
      ),
    );
  }

  /** Of these threads, the ones shared: named in `within`, or carrying one of its labels. */
  private within(threadIds: string[], { threads, labels }: Within) {
    const rows = this.sql`SELECT thread_id, latest_label_ids FROM threads
      WHERE thread_id IN (SELECT value FROM json_each(${JSON.stringify(threadIds)}))`;
    const shared = new Set(
      rows.flatMap((row) => {
        const ids = JSON.parse(String(row.latest_label_ids || '[]')) as string[];
        return threads.includes(String(row.thread_id)) || ids.some((id) => labels.includes(id))
          ? [String(row.thread_id)]
          : [];
      }),
    );
    return threadIds.filter((id) => shared.has(id));
  }

  /**
   * Queues this mailbox's removal, just before its connection row is deleted. It waits, so work
   * under way (a sync, an AI run) ends before the wipe instead of writing after it.
   */
  async scheduleWipe() {
    const mailbox = await withDb((db) =>
      db.query.connection.findFirst({ where: eq(connection.id, this.name) }),
    );
    const provider = mailbox && findMailProvider(mailbox.providerId);
    const prefixes = (mailbox && (await provider?.stores?.(mailbox))) ?? [];
    // Its domain's record may go with it, so what says how it is routed is read now.
    const route = mailbox && {
      providerId: mailbox.providerId,
      email: mailbox.email,
      route: await provider?.addressRoute?.(mailbox.email),
    };
    await this.schedule(WIPE_AFTER_SECONDS, 'wipeRemoved', { prefixes, route });
  }

  /** Deletes all this mailbox holds, once its connection row is gone; retried until it works. */
  async wipeRemoved(left: { prefixes: string[]; route?: RoutedMailbox }) {
    try {
      const kept = await withFreshDb((db) =>
        db.query.connection.findFirst({
          columns: { id: true },
          where: eq(connection.id, this.name),
        }),
      );
      if (kept) return; // The delete failed or was refused.
      this.driver = null;
      const wiped = await wipeMailbox(this.name, { ...left, ...this.labelStore.everSeen() });
      console.info('[mailbox] wiped', { connectionId: this.name, ...wiped });
    } catch (error) {
      logError('mailbox wipe', error, undefined, { id: this.name });
      await this.schedule(WIPE_RETRY_SECONDS, 'wipeRemoved', left);
      return;
    }
    await this.destroy();
  }

  /** Forgets what the AI learned from this mailbox; its mail stays. */
  async forgetMemory() {
    const scope = ourAi(await withDb((db) => ownerAiScope(db, this.name)));
    await forgetMemory(scope, this.labelStore.everSeen().messageIds, this.factQueue);
  }

  /** Queues a thread for facts (new mail in Always mode), then draws them in the background. */
  async queueFacts(threadId: string) {
    this.factQueue.mark(this.driver?.threadBriefs?.([threadId]) ?? []);
    this.ctx.waitUntil(this.drainFacts());
  }

  /** Draws a thread's facts now, at its holder's request; returns the facts kept. */
  async rememberThread(threadId: string) {
    const driver = this.driver;
    const [brief] = driver?.threadBriefs?.([threadId]) ?? [];
    if (!driver || !brief) throw new ReasonError('notThisMailbox');
    return rememberThreadNow(this.name, this.factQueue, brief, driver, threadToXML);
  }

  /** Where remembered facts came from: each thread's sender and date. */
  async factSources(threadIds: string[]) {
    return this.driver?.threadBriefs?.(threadIds) ?? [];
  }

  /** One run at a time; drainFacts holds the rules. */
  private async drainFacts() {
    const driver = this.driver;
    if (this.draining || !driver) return;
    this.draining = true;
    try {
      await drainFacts(this.name, this.factQueue, driver, threadToXML);
    } catch (error) {
      // AI off or over its limit, or a failed call: the thread stays due for the next run.
      if (!(error instanceof ReasonError))
        logError('memory facts', error, undefined, { id: this.name });
    } finally {
      this.draining = false;
    }
  }

  /**
   * The mailbox's contacts, kept in its own storage, for a caller who has checked whose mailbox it
   * is. `reading`: older mail is still being read for them, so ask again.
   */
  async contacts<K extends keyof ContactCalls>(
    mailbox: ContactMailbox,
    method: K,
    ...args: Parameters<ContactCalls[K]>
  ): Promise<{ answer: ReturnType<ContactCalls[K]>; reading: boolean }> {
    const reading = !this.contactStore.complete();
    if (reading && !this.getSchedules().some((s) => s.callback === 'readContacts'))
      await this.schedule(1, 'readContacts', mailbox);
    const calls: ContactCalls = this.contactStore;
    return { answer: calls[method](...args), reading };
  }

  /** Reads older mail for contacts, a batch per run, so nobody waits for it. */
  async readContacts(mailbox: ContactMailbox) {
    if (!this.contactStore.backfill(mailbox)) await this.schedule(1, 'readContacts', mailbox);
  }

  /** After the mailbox passed to someone else (`profilesPassed`). */
  async forgetHolder() {
    this.contactStore.forgetHolder();
  }

  /** The mailbox whose synced mail contacts are learned from. */
  private contactMailbox(): ContactMailbox {
    return {
      email: this.driver?.config.auth.email ?? '',
      tagsFolders: !!findMailProvider(this.providerId)?.capabilities.tagsFolders,
    };
  }

  async getForwardSource(threadId: string, messageId: string) {
    if (!this.driver) throw new Error('No driver available');
    const thread = await this.driver.get(threadId);
    const message = thread.messages.find((item) => item.id === messageId && !item.isDraft);
    if (!message) throw new Error('Forward source message not found');
    const attachments = await this.driver.getMessageAttachments(messageId, {
      fresh: true,
      includeInline: true,
    });
    return { message, attachments };
  }

  async getMessageAttachments(messageId: string) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    return await this.driver.getMessageAttachments(messageId);
  }

  async onConnect() {
    if (!this.driver) await this.setupAuth();
  }

  private authSetup: Promise<void> | undefined;

  public async setupAuth() {
    if (this.authSetup) return this.authSetup;
    this.authSetup = this.initializeAuth();
    try {
      await this.authSetup;
    } finally {
      this.authSetup = undefined;
    }
  }

  private async initializeAuth() {
    if (this.name === 'general') return;
    if (!this.driver) {
      this.agent ??= await getZeroSocketAgent(this.name);
      const { db, conn } = createDb(this.env.HYPERDRIVE.connectionString);
      try {
        // In a transaction, as withFreshDb's: a cached row could hold the login just replaced.
        const _connection = await db.transaction((tx) => namedMailbox(tx, this.name));
        if (_connection) {
          if (!isConnectionActive(_connection)) {
            throw Object.assign(new Error('Connection requires reauthorization'), { code: 401 });
          }
          this.providerId = _connection.providerId;
          this.mailType = _connection.mailType;
          this.driver = await mailProvider(_connection.providerId).open(_connection, {
            db,
            storage: this.mailboxStorage,
          });
        }
      } finally {
        this.ctx.waitUntil(conn.end());
      }
      if (this.driver?.syncMailbox) {
        await this.ensureImapSync();
      } else if (this.driver?.getMailboxHistoryId) {
        await this.ensureHistoryRecovery();
        await this.scheduleHistorySoon();
      } else if (this.driver && !(await this.ctx.storage.get('mail_initial_import_scheduled'))) {
        if ((await this.getThreadCount()) === 0) await this.schedule(1, 'syncFolders');
        await this.ctx.storage.put('mail_initial_import_scheduled', true);
      }
    }
  }

  /** The DO's SQLite, in the shape the mailbox stores expect. */
  private get mailboxStorage(): LabelStorage {
    return {
      exec: (query, ...args) => this.ctx.storage.sql.exec(query, ...args),
      transaction: (fn) => this.ctx.storage.transactionSync(fn),
    };
  }

  // ---- Push-delivered mailboxes ----------------------------------------------------------

  /** Inbound delivery from Email Routing: file the message, then import what changed. */
  async deliverMail(connectionId: string, raw: Uint8Array, labelIds?: string[]) {
    await this.rememberName(connectionId);
    if (!this.driver) await this.setupAuth();
    const driver = this.driver as MailManager | null;
    if (!driver?.deliver) throw new Error('This mailbox does not accept pushed mail');
    const result = await driver.deliver(raw, labelIds);
    // Import the new mail now; the search-field backfill runs on its own alarm, not here.
    if (await this.importImapWork(driver)) await this.scheduleImapSyncSoon(500);
    await this.publishSyncProgress();
    return result;
  }

  // ---- IMAP (pull-based) sync ------------------------------------------------------------

  private async ensureImapSync() {
    // A push-only mailbox has no poll to pick up work added since it started (the
    // search-field backfill): every setup runs a pass, which does nothing once that is done.
    if (this.driver?.pushOnly) return this.scheduleImapSyncSoon(1000);
    if (
      !this.getSchedules().some(
        (schedule) => schedule.callback === 'runImapSync' && schedule.type === 'cron',
      )
    ) {
      await this.schedule('* * * * *', 'runImapSync');
    }
    if (!(await this.ctx.storage.get('imap_sync_started'))) {
      await this.ctx.storage.put('imap_sync_started', true);
      await this.scheduleImapSyncSoon(1000);
    }
  }

  private async scheduleImapSyncSoon(delayMs = 3000) {
    const due = Date.now() + delayMs;
    const pending = this.getSchedules().some(
      (schedule) =>
        schedule.callback === 'runImapSync' &&
        schedule.type !== 'cron' &&
        schedule.time * 1000 <= due + 1000,
    );
    if (!pending) await this.schedule(new Date(due), 'runImapSync');
  }

  private imapSyncInFlight = false;
  /** A push arrived while a pass was running; run another right after it. */
  private imapSyncRequested = false;

  /** One bounded IMAP sync pass, then re-imports the threads it changed. */
  async runImapSync() {
    if (this.name === 'general' || this.name.includes('aggregate')) return;
    if (this.imapSyncInFlight) {
      this.imapSyncRequested = true;
      return;
    }
    this.imapSyncInFlight = true;
    this.imapSyncRequested = false;
    try {
      if (!this.driver) await this.setupAuth().catch(() => {});
      const driver = this.driver as MailManager | null;
      if (!driver?.syncMailbox) {
        // Connection deleted or awaiting reconnect: stop polling until it is set up again.
        await this.stopImapSync();
        return;
      }
      let complete = true;
      try {
        const result = await driver.syncMailbox();
        complete = result.complete;
        if (complete) this.historyStore.finishImport(true);
        await this.ctx.storage.put('imap_sync_state', {
          lastRunAt: Date.now(),
          lastError: null,
          complete,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        await this.ctx.storage.put('imap_sync_state', {
          lastRunAt: Date.now(),
          // Shown to the user as the sync's reason.
          lastError: scrub(message),
          complete: false,
        });
        if (message.includes('invalid_grant')) {
          // Reconnected while this ran: the old login was refused, not the new one.
          if (this.driver === driver) await this.disconnectImap();
          else await this.scheduleImapSyncSoon(500);
          return;
        }
        console.warn('[runImapSync] sync failed', { connectionId: this.name, error: message });
      }
      // Even a failed pass may have indexed some new mail before it stopped.
      const remaining = await this.importImapWork(driver);
      if (this.imapSyncRequested) await this.scheduleImapSyncSoon(200);
      else if (!complete || remaining)
        await this.scheduleImapSyncSoon(remaining ? 500 : driver.syncPauseMs);
      await this.publishSyncProgress();
      // The minute poll also (re)starts push for users active through the REST API.
      await this.ensureImapIdle();
    } finally {
      this.imapSyncInFlight = false;
    }
  }

  /** Imports the threads the index changed and admits AI runs; returns how many are still queued. */
  private async importImapWork(driver: MailManager) {
    this.admitImapAiRuns(driver);
    const remaining = await this.withMailboxWork(() => this.importImapChanges(driver));
    this.dispatchDueAiRuns();
    return remaining;
  }

  // ---- IMAP push (IDLE), only while the user is active ------------------------------------

  private imapIdleRunning = false;
  private imapIdleAbort: AbortController | null = null;

  /** Browser sockets open on this mailbox's ZeroAgent, reported on connect/close. */
  async setClientPresence(connectionId: string, count: number) {
    await this.rememberName(connectionId);
    await this.ctx.storage.put(IMAP_PRESENCE_KEY, { count, at: Date.now() });
    if (count > 0) await this.ensureImapIdle();
  }

  /** Active = an app tab is connected, or the mailbox was used in the last 15 minutes. */
  private async isUserActive() {
    const presence = await this.ctx.storage.get<{ count: number; at: number }>(IMAP_PRESENCE_KEY);
    // A count with no update for hours means the agent was evicted without onClose.
    if (presence && presence.count > 0 && Date.now() - presence.at < IMAP_PRESENCE_TTL_MS)
      return true;
    return Date.now() - Number(this.historyStore.state().active_at) < IMAP_ACTIVE_WINDOW_MS;
  }

  /** Starts an IDLE session soon if push is enabled, supported and the user is active. */
  private async ensureImapIdle() {
    if (this.env.IMAP_IDLE_ENABLED === 'false' || this.imapIdleRunning) return;
    if (!this.driver) await this.setupAuth().catch(() => {});
    if (!this.driver?.waitForInboxChange) return;
    if (await this.ctx.storage.get(IMAP_IDLE_UNSUPPORTED_KEY)) return;
    const backoffUntil = (await this.ctx.storage.get<number>(IMAP_IDLE_BACKOFF_KEY)) ?? 0;
    if (backoffUntil > Date.now()) return;
    if (!(await this.isUserActive())) return;
    const pending = this.getSchedules().some(
      (schedule) => schedule.callback === 'runImapIdle' && schedule.type !== 'cron',
    );
    if (!pending) await this.schedule(new Date(Date.now() + 500), 'runImapIdle');
  }

  /**
   * Schedule callback that starts a push session. The session is not awaited: the agents
   * SDK runs schedule callbacks one at a time and arms the next alarm only after they
   * return, so awaiting would stall the minute poll, AI dispatch and the label outbox.
   * The minute poll's alarm keeps the DO resident; if it is evicted anyway, the next poll
   * restarts push (ensureImapIdle).
   */
  async runImapIdle() {
    if (this.name === 'general' || this.name.includes('aggregate')) return;
    if (this.imapIdleRunning || this.env.IMAP_IDLE_ENABLED === 'false') return;
    this.imapIdleRunning = true;
    void this.imapIdleSession().catch((error: unknown) =>
      console.error('[imap-idle] session crashed', {
        connectionId: this.name,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  /**
   * One bounded push session: IDLEs on INBOX in short slices, re-checking that the user is
   * still active, and syncs right after every change. Chains another session while the
   * user stays active.
   */
  private async imapIdleSession() {
    const abort = new AbortController();
    this.imapIdleAbort = abort;
    const sessionEnd = Date.now() + IMAP_IDLE_SESSION_MS;
    let failures = 0;
    let stop = false;
    let changes = 0;
    try {
      while (!stop && !abort.signal.aborted && Date.now() < sessionEnd) {
        if (!(await this.isUserActive())) break;
        if (!this.driver) await this.setupAuth().catch(() => {});
        const driver = this.driver as MailManager | null;
        if (!driver?.waitForInboxChange || !driver.syncMailbox) break;
        let outcome: Awaited<ReturnType<NonNullable<MailManager['waitForInboxChange']>>>;
        try {
          outcome = await driver.waitForInboxChange({
            maxMs: Math.min(IMAP_IDLE_SLICE_MS, sessionEnd - Date.now()),
            signal: abort.signal,
          });
          failures = 0;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          failures++;
          console.warn('[imap-idle] wait failed', { connectionId: this.name, failures, message });
          if (message.includes('invalid_grant') || failures >= 3) {
            // Back off; the minute poll keeps the mailbox current meanwhile.
            await this.ctx.storage.put(
              IMAP_IDLE_BACKOFF_KEY,
              Date.now() + Math.min(30, 2 ** failures) * 60_000,
            );
            stop = true;
          } else await new Promise((resolve) => setTimeout(resolve, 1000 * 2 ** failures));
          continue;
        }
        if (outcome === 'unsupported') {
          await this.ctx.storage.put(IMAP_IDLE_UNSUPPORTED_KEY, true);
          stop = true;
        } else if (outcome === 'aborted') stop = true;
        else if (outcome === 'changed') {
          changes++;
          // Let a burst of untagged updates settle, then sync immediately.
          await new Promise((resolve) => setTimeout(resolve, IMAP_IDLE_DEBOUNCE_MS));
          await this.runImapSync();
        }
      }
    } finally {
      this.imapIdleRunning = false;
      if (this.imapIdleAbort === abort) this.imapIdleAbort = null;
      console.log('[imap-idle] session ended', { connectionId: this.name, changes });
      const resume = !stop && !abort.signal.aborted && (await this.isUserActive());
      if (resume) await this.schedule(new Date(Date.now() + 100), 'runImapIdle');
      else await this.driver?.stopWatching?.().catch(() => {});
    }
  }

  private async stopImapIdle() {
    this.imapIdleAbort?.abort();
    for (const schedule of this.getSchedules())
      if (schedule.callback === 'runImapIdle') await this.cancelSchedule(schedule.id);
    await this.driver?.stopWatching?.().catch(() => {});
  }

  /**
   * Records an owed AI thread workflow run for every thread that received new incoming
   * mail in the last IMAP sync pass: the IMAP counterpart of `selectAiThreads` on a Gmail
   * history delta. The run becomes dispatchable once the thread import lands.
   */
  private admitImapAiRuns(driver: MailManager) {
    const threads = driver.takeNewMailThreads?.() ?? [];
    if (!threads.length || this.env.DISABLE_WORKFLOWS === 'true') return;
    // Same backfill guard as Gmail: a pass this large is a bulk import, not live mail.
    if (threads.length > LIVE_AI_THREAD_LIMIT) return;
    for (const threadId of threads) this.historyStore.markAiPending(threadId);
  }

  /** IMAP mailboxes have no history tick; a settled AI run re-dispatches through this. */
  async runImapAiDispatch() {
    if (!this.driver) await this.setupAuth().catch(() => {});
    if (!this.driver?.syncMailbox) return;
    this.dispatchDueAiRuns();
  }

  private async scheduleImapAiDispatchSoon(delayMs = 2000) {
    const due = Date.now() + delayMs;
    const pending = this.getSchedules().some(
      (schedule) =>
        schedule.callback === 'runImapAiDispatch' &&
        schedule.type !== 'cron' &&
        schedule.time * 1000 <= due + 1000,
    );
    if (!pending) await this.schedule(new Date(due), 'runImapAiDispatch');
  }

  /** Imports up to `limit` changed threads; returns how many are still queued. */
  private async importImapChanges(driver: MailManager, limit = 50) {
    const ids = driver.pendingThreadChanges?.(limit) ?? [];
    const done: string[] = [];
    let broadcast = false;
    for (const threadId of ids) {
      try {
        const result = await this.importThread({ threadId });
        if (result.success) {
          const present = new Set(result.threadData?.messages.map((message) => message.id) ?? []);
          // IMAP threads can lose messages (moved out by a merge, expunged); drop stale rows.
          for (const row of this.ctx.storage.sql
            .exec<{
              message_id: string;
            }>('SELECT message_id FROM mail_message_labels WHERE thread_id = ?', threadId)
            .toArray())
            if (!present.has(row.message_id))
              this.ctx.storage.sql.exec(
                'DELETE FROM mail_message_labels WHERE message_id = ?',
                row.message_id,
              );
          this.refreshThreadLabels(threadId);
          this.historyStore.markAiReady(threadId);
          done.push(threadId);
          broadcast = true;
        } else if (result.reason === 'No latest message') {
          await this.removeImapThread(threadId);
          done.push(threadId);
          broadcast = true;
        }
      } catch (error) {
        console.warn('[importImapChanges] import failed', { threadId, error: String(error) });
      }
    }
    driver.acknowledgeThreadChanges?.(done);
    if (broadcast)
      await this.agent?.broadcastChatMessage({
        type: OutgoingMessageType.Mail_List,
        folder: 'inbox',
      });
    return driver.pendingThreadChanges?.(1).length ?? 0;
  }

  private async removeImapThread(threadId: string) {
    this.historyStore.removeAiRun(threadId);
    this.ctx.storage.sql.exec('DELETE FROM threads WHERE thread_id = ?', threadId);
    this.ctx.storage.sql.exec('DELETE FROM mail_message_labels WHERE thread_id = ?', threadId);
    this.labelStore.removeSyntheticThreadLabels(threadId);
    await this.env.THREADS_BUCKET.delete(this.getThreadKey(threadId)).catch(() => {});
  }

  /** Credentials were rejected: mark the connection for reconnect and stop polling. */
  private async disconnectImap() {
    const { db, conn } = createDb(this.env.HYPERDRIVE.connectionString);
    try {
      await db
        .update(connection)
        .set({ ...disconnectedTokens, updatedAt: new Date() })
        .where(eq(connection.id, this.name));
      await db
        .update(connectionImap)
        .set({ status: 'auth_failed', updatedAt: new Date() })
        .where(eq(connectionImap.connectionId, this.name));
    } finally {
      this.ctx.waitUntil(conn.end());
    }
    await this.stopImapSync();
    await this.driver?.dispose?.();
    this.driver = null;
  }

  private async stopImapSync() {
    await this.stopImapIdle();
    for (const schedule of this.getSchedules())
      if (schedule.callback === 'runImapSync') await this.cancelSchedule(schedule.id);
    await this.ctx.storage.delete('imap_sync_started');
  }

  /** After a local mutation, re-sync soon so the imported threads reflect the server. */
  private async afterImapMutation() {
    if (this.driver?.syncMailbox) await this.scheduleImapSyncSoon(1500);
  }

  async syncFolders() {
    if (this.name === 'general') return;
    // Skip sync for aggregate instances - they should only mirror primary operations
    // The multi-stub pattern ensures aggregate gets operations in background
    if (this.name.includes('aggregate')) {
      console.log('[syncFolders] Skipping sync for aggregate instance');
      return;
    }

    const threadCount = await this.getThreadCount();
    if (threadCount < maxCount) {
      console.log(
        `[syncFolders] Starting folder sync for ${this.name} (threadCount: ${threadCount})`,
      );
      this.ctx.waitUntil(this.syncThreads('inbox'));
      this.ctx.waitUntil(this.syncThreads('sent'));
      this.ctx.waitUntil(this.syncThreads('spam'));
    } else {
      console.log(
        `[syncFolders] Skipping sync for ${this.name} - threadCount (${threadCount}) >= maxCount (${maxCount})`,
      );
    }
  }

  async rawListThreads(params: {
    folder: string;
    query?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string;
  }): Promise<IGetThreadsResponse> {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const response = await this.listOrSearch(params);
    // Search in Archive follows the Archive list: snoozed mail shows in Snoozed only.
    if (params.folder !== FOLDERS.ARCHIVE) return response;
    return {
      ...response,
      threads: response.threads.filter(
        (thread) => !this.labelStore.getSyntheticThreadLabels(thread.id).includes('SNOOZED'),
      ),
    };
  }

  private async listOrSearch(params: Parameters<ZeroDriver['rawListThreads']>[0]) {
    if (!params.query?.trim() || !this.driver!.batchModifyMessageLabels)
      return this.driver!.list(params);
    this.historyStore.activate(Date.now());
    const state = this.historyStore.state();
    const response = await this.searchStore.read(
      params,
      Date.now(),
      JSON.stringify([state.cursor, state.requested, state.snapshot_baseline]),
      (search) => this.driver!.list(search),
    );
    return this.overlayPendingLabels(params.query, response);
  }

  /**
   * Provider search lags queued label writes (outbox dispatch + Gmail indexing),
   * so e.g. a thread just marked read would keep matching `is:unread`. Drop
   * threads whose locally pending labels make the query definitely false.
   */
  private overlayPendingLabels(query: string, response: IGetThreadsResponse) {
    const matches = compileLabelMatcher(query);
    if (!matches || !response.threads.length) return response;
    const pending = this.labelStore.pendingThreadMessageLabels(
      response.threads.map((thread) => thread.id),
    );
    if (!pending.size) return response;
    return {
      ...response,
      threads: response.threads.filter((thread) => {
        const messages = pending.get(thread.id);
        return !messages || matches(messages);
      }),
    };
  }

  async getThread(threadId: string, includeDrafts: boolean = false) {
    return await this.getThreadFromDB(threadId, includeDrafts);
  }

  /**
   * Body-free row data for a page of list results, read in one RPC. A thread that fails or
   * isn't imported yet maps to null and the client fetches it individually instead.
   */
  async getThreadListSummaries(threadIds: string[]): Promise<(ThreadListSummary | null)[]> {
    if (!threadIds.length) return [];
    const started = performance.now();
    let fallbackCount = 0;
    this.historyStore.activate(Date.now());

    // One indexed read for the page; only threads the snapshot can't answer touch R2.
    const placeholders = threadIds.map(() => '?').join(',');
    const stored = new Map<string, { json: string | null; summary: StoredThreadSummary | null }>();
    for (const row of this.ctx.storage.sql.exec<{ thread_id: string; summary_json: string | null }>(
      `SELECT thread_id, summary_json FROM threads WHERE thread_id IN (${placeholders})`,
      ...threadIds,
    )) {
      const summary = parseStoredThreadSummary(row.summary_json);
      stored.set(String(row.thread_id), { json: row.summary_json, summary });
    }

    const summaries = await Promise.all(
      threadIds.map(async (id) => {
        try {
          const cached = stored.get(id);
          const snapshot = cached?.summary;
          if (snapshot) {
            const resolved = resolveStoredThreadSummary(id, snapshot, this.labelStore);
            if (resolved.kind === 'summary') return resolved.summary;
            if (resolved.kind === 'empty') return null;
          }
          // No snapshot yet (stored before the column existed) or it can't answer exactly.
          fallbackCount++;
          const thread = await this.getThreadFromDB(id, true);
          if (thread.messages.length) {
            repairStoredThreadSummary(this.mailboxStorage, id, thread, cached?.json ?? null);
          }
          return toThreadListSummary(thread);
        } catch (error) {
          console.warn('[getThreadListSummaries] Failed for', id, error);
          return null;
        }
      }),
    );
    console.debug('[mailbox] Row summaries', {
      count: threadIds.length,
      fallbackCount,
      missingCount: summaries.filter((summary) => !summary).length,
      durationMs: Math.round(performance.now() - started),
    });
    return summaries;
  }

  //   async markThreadsRead(threadIds: string[]) {
  //     if (!this.driver) {
  //       throw new Error('No driver available');
  //     }
  //     return await this.driver.modifyLabels(threadIds, {
  //       addLabels: [],
  //       removeLabels: ['UNREAD'],
  //     });
  //   }

  //   async markThreadsUnread(threadIds: string[]) {
  //     if (!this.driver) {
  //       throw new Error('No driver available');
  //     }
  //     return await this.driver.modifyLabels(threadIds, {
  //       addLabels: ['UNREAD'],
  //       removeLabels: [],
  //     });
  //   }

  /** Every label change from the app and the AI tools goes through here. */
  async modifyLabels(threadIds: string[], addLabelIds: string[], removeLabelIds: string[]) {
    const { providerAdd, providerRemove, syntheticAdd, syntheticRemove } = splitLabelMutation(
      addLabelIds,
      removeLabelIds,
    );
    // An explicit unsnooze always drops the wake time; Bin or Spam only for mail that was snoozed,
    // so binning a thousand threads isn't a thousand KV deletes.
    const snoozeEnds = removeLabelIds.includes('SNOOZED')
      ? threadIds
      : syntheticRemove.includes('SNOOZED')
        ? threadIds.filter((id) => this.labelStore.threadLabels(id).includes('SNOOZED'))
        : [];
    if (!this.driver) await this.setupAuth();
    const result = updatesLabelIndex(providerAdd, providerRemove, !!this.driver?.applyTagLabels)
      ? await this.setThreadLabels(
          threadIds,
          providerAdd,
          providerRemove,
          syntheticAdd,
          syntheticRemove,
        )
      : // Gmail and Outlook keep other ids (names, ARCHIVE) and synthetic labels in the app only.
        !addLabelIds.length && !removeLabelIds.length
        ? []
        : await Promise.all(
            threadIds.map((id) => this.modifyThreadLabelsInDB(id, addLabelIds, removeLabelIds)),
          );
    if (snoozeEnds.length) await this.forgetWakeTimes(snoozeEnds);
    return result;
  }

  /** Drops the wake times of threads no longer snoozed, so the wake cron leaves them alone. */
  private forgetWakeTimes(threadIds: string[]) {
    return Promise.all(
      threadIds.map((id) => this.env.snoozed_emails.delete(`${id}__${this.name}`)),
    );
  }

  async listHistory<T>(historyId: string) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const result = await this.driver.listHistory<T>(historyId);
    for (const history of result.history as gmail_v1.Schema$History[]) {
      for (const [changes, addition] of [
        [history.labelsAdded, true],
        [history.labelsRemoved, false],
      ] as const) {
        for (const change of changes ?? []) {
          if (!change.message?.id || !change.message.threadId) continue;
          await this.hydrateMessageLabels(change.message.threadId);
          const threadId = this.labelStore.applyProviderLabels(
            change.message.id,
            addition ? (change.labelIds ?? []) : [],
            addition ? [] : (change.labelIds ?? []),
          );
          if (threadId) this.refreshThreadLabels(threadId);
        }
      }
    }
    return result;
  }

  private refreshThreadLabels(threadId: string) {
    const labels = this.labelStore.threadLabels(threadId);
    void this.sql`UPDATE threads SET latest_label_ids = ${JSON.stringify(labels)},
      updated_at = CURRENT_TIMESTAMP WHERE thread_id = ${threadId}`;
    if (!labels.includes('SPAM')) return;
    const [row] = this.sql`SELECT summary_json, latest_label_ids FROM threads
      WHERE thread_id = ${threadId}`;
    if (row) this.contactStore.observeThread(row, this.contactMailbox());
  }

  private async hydrateMessageLabels(threadId: string, cachedThread?: IGetThreadResponse) {
    const store = this.labelStore;
    if (store.isThreadDeleted(threadId)) return;
    const stored = this.ctx.storage.sql
      .exec('SELECT message_id FROM mail_message_labels WHERE thread_id = ? LIMIT 1', threadId)
      .toArray();
    if (stored.length) return;
    let thread = cachedThread;
    if (!thread) {
      const body = await this.env.THREADS_BUCKET.get(this.getThreadKey(threadId));
      if (!body) return;
      thread = JSON.parse(await body.text()) as IGetThreadResponse;
    }
    store.importMessages(
      threadId,
      thread.messages.map((message) => ({
        id: message.id,
        labels: message.tags.map((tag) => tag.id),
      })),
      thread.providerHistoryId,
    );
  }

  async setThreadsUnread(threadIds: string[], unread: boolean) {
    return this.setThreadLabels(threadIds, unread ? ['UNREAD'] : [], unread ? [] : ['UNREAD']);
  }

  async setThreadsStarred(threadIds: string[], starred?: boolean) {
    const ids = [...new Set(threadIds)];
    if (!ids.length) return { success: false, starred: false };
    for (const id of ids) await this.ensureMutationLabels(id);
    const desired =
      starred ?? !ids.some((id) => this.labelStore.threadLabels(id).includes('STARRED'));
    await this.setThreadLabels(ids, desired ? ['STARRED'] : [], desired ? [] : ['STARRED']);
    return { success: true, starred: desired };
  }

  async setThreadsImportant(threadIds: string[], important?: boolean) {
    const ids = [...new Set(threadIds)];
    if (!ids.length) return { success: false, important: false };
    for (const id of ids) await this.ensureMutationLabels(id);
    const desired =
      important ?? !ids.some((id) => this.labelStore.threadLabels(id).includes('IMPORTANT'));
    await this.setThreadLabels(ids, desired ? ['IMPORTANT'] : [], desired ? [] : ['IMPORTANT']);
    return { success: true, important: desired };
  }

  private async ensureMutationLabels(threadId: string) {
    await this.hydrateMessageLabels(threadId);
    const stored = this.ctx.storage.sql
      .exec('SELECT message_id FROM mail_message_labels WHERE thread_id = ? LIMIT 1', threadId)
      .toArray();
    if (stored.length) return;
    const result = await this.syncThread({ threadId, durable: true });
    if (!result.success) throw new Error(result.reason ?? `Could not load thread ${threadId}`);
  }

  async setThreadLabels(
    threadIds: string[],
    addLabels: string[],
    removeLabels: string[],
    syntheticAdd: string[] = [],
    syntheticRemove: string[] = [],
  ) {
    ({ addLabels, removeLabels } = normalizeDurableLabelMutation(addLabels, removeLabels));
    const ids = [...new Set(threadIds)];
    if (!ids.length) return [];
    this.historyStore.activate(Date.now());
    if (!this.driver) await this.setupAuth();
    if (!this.driver?.batchModifyMessageLabels) {
      if (!this.driver) throw new Error('No driver available');
      await this.driver.modifyLabels(ids, { addLabels, removeLabels });
      await this.afterImapMutation();
      for (const threadId of ids) {
        await this.hydrateMessageLabels(threadId);
        for (const row of this.ctx.storage.sql.exec(
          'SELECT message_id FROM mail_message_labels WHERE thread_id = ?',
          threadId,
        )) {
          this.labelStore.applyProviderLabels(String(row.message_id), addLabels, removeLabels);
        }
      }
      return Promise.all(
        ids.map((id) =>
          this.modifyThreadLabelsInDB(
            id,
            [...addLabels, ...syntheticAdd],
            [...removeLabels, ...syntheticRemove],
          ),
        ),
      );
    }
    const store = this.labelStore;
    for (const threadId of ids) {
      await this.ensureMutationLabels(threadId);
    }
    await this.ensureUnreadRecovery();
    await this.ensureHistoryRecovery();
    store.setThreadLabels(ids, addLabels, removeLabels, Date.now(), () => {
      if (
        [...addLabels, ...removeLabels].some((label) => ['INBOX', 'SPAM', 'TRASH'].includes(label))
      )
        this.cleanupStore.recordMove(ids);
      for (const threadId of ids) {
        if (syntheticAdd.length || syntheticRemove.length)
          store.setSyntheticThreadLabels(threadId, syntheticAdd, syntheticRemove);
        this.refreshThreadLabels(threadId);
        this.historyStore.notify(threadId);
      }
    });
    this.invalidateSearches();
    await this.schedule(1, 'flushUnreadOutbox');
    await this.scheduleHistorySoon();
    return ids.map((threadId) => ({ success: true, threadId, queued: true }));
  }

  async labelSyncStatus() {
    return this.labelStore.status();
  }
  async retryLabelSync() {
    return this.retryUnreadSync();
  }

  async unreadSyncStatus() {
    return this.labelStore.status();
  }

  async retryUnreadSync() {
    this.driver = null;
    await this.setupAuth();
    this.labelStore.retryBlocked(Date.now());
    await this.ensureUnreadRecovery();
    await this.schedule(1, 'flushUnreadOutbox');
  }

  async flushUnreadOutbox() {
    return withGmailPriority('foreground', () =>
      this.withMailboxWork(() => this.deliverUnreadOutbox()),
    );
  }

  private async deliverUnreadOutbox() {
    if (this.unreadFlushInProgress) return;
    this.unreadFlushInProgress = true;
    const store = this.labelStore;
    try {
      const batch = store.pendingBatches(Date.now())[0];
      if (!batch) return;
      store.delayDispatch(Date.now() + 1000);
      try {
        if (!this.driver) await this.setupAuth();
        if (!this.driver?.batchModifyMessageLabels) throw new Error('Gmail driver unavailable');
        if (
          !this.historyStore.state().cursor &&
          !this.historyStore.state().snapshot_baseline &&
          this.driver.getMailboxHistoryId
        ) {
          this.historyStore.beginSnapshot(await this.driver.getMailboxHistoryId());
        }
        await Effect.runPromise(
          Effect.tryPromise({
            try: () =>
              this.driver!.batchModifyMessageLabels!(
                batch.ids,
                batch.addLabelIds,
                batch.removeLabelIds,
              ),
            catch: (error) => error,
          }),
        );
        store.acknowledge(batch);
        this.invalidateSearches();
        await this.signalMailboxHistory();
      } catch (error) {
        const failure = gmailDeliveryFailure(
          error,
          Math.max(...batch.operations.map((op) => op.attempts)),
        );
        store.defer(
          batch,
          Date.now() + failure.delayMs,
          failure.reason,
          failure.blocked,
          failure.reason !== 'quota_deferred',
        );
        if (failure.reason === 'rate_limited') store.delayDispatch(Date.now() + failure.delayMs);
        if (failure.reason === 'rate_limited')
          this.historyStore.delayDispatch(Date.now() + failure.delayMs);
        console.error('[label-outbox]', {
          reason: failure.reason,
          blocked: failure.blocked,
          count: batch.ids.length,
        });
      }
    } finally {
      this.unreadFlushInProgress = false;
      try {
        try {
          await this.publishSyncProgress();
        } catch (error) {
          console.warn('[label-outbox] progress broadcast failed', error);
        }
      } catch (error) {
        console.warn('[mailbox-sync] progress broadcast failed', error);
      }
      const due = store.nextAttempt();
      if (due !== undefined)
        await this.schedule(new Date(Math.max(due, Date.now() + 1000)), 'flushUnreadOutbox');
      else {
        for (const schedule of this.getSchedules()) {
          if (schedule.callback === 'flushUnreadOutbox' && schedule.type === 'cron')
            await this.cancelSchedule(schedule.id);
        }
      }
    }
  }

  async getUserLabels() {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const labels = await this.driver.getUserLabels();
    if (this.driver.batchModifyMessageLabels) this.countStore.saveCatalogue(labels, Date.now());
    return labels;
  }

  async getLabel(id: string) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    return await this.driver.getLabel(id);
  }

  async createLabel(
    params: {
      name: string;
      color?: {
        backgroundColor: string;
        textColor: string;
      };
    },
    options?: { kind?: 'tag' | 'folder' },
  ) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const result = await this.driver.createLabel(params, options);
    this.invalidateSearches();
    if (this.driver.batchModifyMessageLabels) this.countStore.invalidate();
    return result;
  }

  async bulkDelete(threadIds: string[]) {
    return this.setThreadLabels(threadIds, ['TRASH'], ['INBOX']);
  }

  async bulkArchive(threadIds: string[]) {
    return this.setThreadLabels(threadIds, [], ['INBOX']);
  }

  async updateLabel(
    id: string,
    label: { name: string; color?: { backgroundColor: string; textColor: string } },
  ) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const result = await this.driver.updateLabel(id, label);
    this.invalidateSearches();
    if (this.driver.batchModifyMessageLabels) this.countStore.invalidate();
    return result;
  }

  async deleteLabel(id: string) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const result = await this.driver.deleteLabel(id);
    if (result) return result;
    this.labelStore.forgetAppLabel(id);
    this.invalidateSearches();
    if (this.driver.batchModifyMessageLabels) this.countStore.invalidate();
    return result;
  }

  async createDraft(draftData: CreateDraftData) {
    // Mail on its way out owns its draft: an edit would be lost.
    const refused = draftData.id && this.outboxStore.draftRefusal(draftData.id);
    if (refused) return refused;
    // First, so an email sent meanwhile can't take the draft with this change in it.
    if (draftData.id) this.outboxStore.draftChanged(draftData.id);
    return this.saveDraft(draftData).catch((error: unknown) => {
      const fate = fateOf(error);
      if (fate.is === 'notSent' && fate.reason === 'draftGone') return DRAFT_GONE;
      throw error;
    });
  }

  private async saveDraft(draftData: CreateDraftData) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const { signatureId, ...draft } = draftData;
    const result = await this.driver.createDraft(draft);
    if (result.id) {
      const key = draftSignature(result.id);
      await (signatureId === undefined
        ? this.ctx.storage.delete(key)
        : this.ctx.storage.put(key, signatureId));
    }
    this.invalidateDrafts();
    this.invalidateSearches();
    await this.afterImapMutation();
    return result;
  }

  async listThreadDrafts(threadId: string) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    return (await this.driver.listThreadDrafts(threadId)).filter(
      ({ draftId }) => !this.outboxStore.draftRefusal(draftId),
    );
  }

  /** `send`: its email is on its way from another mailbox, which claimed the draft under it. */
  async deleteDraft(id: string, send?: string) {
    // What was written after its email was held stays.
    if (send !== undefined && this.outboxStore.changedSince(id)) return;
    const claimed = send !== undefined && this.outboxStore.keepClaim(id, send);
    const refused = claimed ? null : this.outboxStore.draftRefusal(id);
    if (refused) return refused;
    if (!this.driver) {
      throw new Error('No driver available');
    }
    await this.driver.deleteDraft(id);
    await this.ctx.storage.delete(draftSignature(id));
    this.invalidateDrafts();
    this.invalidateSearches();
    await this.afterImapMutation();
  }

  async getDraft(id: string, options?: { fresh?: boolean }) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    if (this.driver.hasDraft?.(id) === false) return DRAFT_GONE;
    const draft = options?.fresh
      ? await this.driver.getDraft(id, { includeInline: true })
      : this.driver.batchModifyMessageLabels
        ? await this.draftStore.get(id, Date.now(), this.draftHistoryStamp(), () =>
            this.driver!.getDraft(id),
          )
        : await this.driver.getDraft(id);
    return { ...draft, signatureId: await this.ctx.storage.get<string | null>(draftSignature(id)) };
  }

  async listDrafts(params: { q?: string; maxResults?: number; pageToken?: string }) {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    const page = await (this.driver.batchModifyMessageLabels
      ? this.draftStore.list(params, Date.now(), this.draftHistoryStamp(), (drafts) =>
          this.driver!.listDrafts(drafts),
        )
      : this.driver.listDrafts(params));
    return {
      ...page,
      threads: page.threads.filter(({ id }) => !this.outboxStore.draftRefusal(id)),
    };
  }

  async sendingStatus() {
    return (
      (await this.driver?.sendingStatus?.()) ?? (await this.connectedMarketing?.usage()) ?? null
    );
  }

  async folderState(folder: string) {
    return (await this.driver?.folderState?.(folder)) ?? {};
  }

  /** Outreach sending (MailManager.sending), for providers that declare it. */
  async outreach<K extends keyof OutreachSending>(
    method: K,
    ...args: Parameters<OutreachSending[K]>
  ): Promise<OutreachAnswer<Awaited<ReturnType<OutreachSending[K]>>>> {
    if (!this.driver) await this.setupAuth();
    const sending: Partial<OutreachMethods> | undefined =
      this.driver?.sending ?? this.connectedMarketing?.sending;
    const call = sending?.[method];
    if (!call) throw new Error(`This mailbox has no outreach ${method}`);
    try {
      return { done: await call.apply(sending, args) };
    } catch (error) {
      const refused = outreachRefusal(error);
      if (!refused) throw error;
      return refused;
    }
  }

  /**
   * Inbox threads whose latest message is from a person other than this mailbox: they wait on a
   * reply. The provider's own senders and the usual automated addresses never do. Counting reads
   * every thread, so the count is kept until a thread or the mailbox's aliases change
   * (threads_revision, own). Providers change aliases without telling us, so they are read again
   * once older than ALIASES_MAX_AGE_MS; new mail alone doesn't ask the provider.
   */
  async waitingOnReply() {
    const [row] = this.sql`SELECT revision FROM threads_revision WHERE id = 1`;
    const revision = Number(row?.revision);
    const cached = this.waiting;
    const fresh = cached && Date.now() - cached.aliasesAt < ALIASES_MAX_AGE_MS;
    const own = fresh
      ? cached.own
      : JSON.stringify(
          (await this.getEmailAliases()).map((alias) => alias.email.toLowerCase()).sort(),
        );
    const count =
      cached?.revision === revision && cached.own === own
        ? cached.count
        : this.countWaitingOnReply(own);
    this.waiting = { revision, own, count, aliasesAt: fresh ? cached.aliasesAt : Date.now() };
    return count;
  }

  private notPeople() {
    return [...AUTOMATED_SENDERS, ...(this.driver?.automatedSenders?.() ?? [])];
  }

  private countWaitingOnReply(own: string) {
    const [row] = this.sql`
      SELECT COUNT(*) AS waiting FROM threads
      WHERE EXISTS (SELECT 1 FROM json_each(latest_label_ids) WHERE value = 'INBOX')
        AND lower(json_extract(latest_sender, '$.email'))
          NOT IN (SELECT value FROM json_each(${own}))
        AND NOT EXISTS (
          SELECT 1 FROM json_each(${JSON.stringify(this.notPeople())})
          WHERE lower(json_extract(latest_sender, '$.email')) GLOB value
        )
    `;
    return Number(row?.waiting ?? 0);
  }

  // Additional mail operations
  async count() {
    if (!this.driver) {
      throw new Error('No driver available');
    }
    if (!this.driver.batchModifyMessageLabels) {
      // Archive counts the threads its list shows, so snoozed mail isn't counted there.
      const [archived] = this.ctx.storage.sql
        .exec(`SELECT COUNT(*) AS n FROM threads WHERE ${IN_FOLDER_SQL}`, 'ARCHIVE')
        .toArray();
      return (await this.driver.count()).map((row) =>
        row.labelId === 'ARCHIVE' ? { ...row, count: Number(archived?.n ?? 0) } : row,
      );
    }
    const counts = await this.countStore.read(
      Date.now(),
      this.historyStore.state().cursor ? String(this.historyStore.state().cursor) : null,
      async () =>
        (await this.driver!.count()).map((row) => ({
          labelId: row.labelId,
          label: row.label ?? '',
          count: row.count ?? NaN,
        })),
      () => this.driver!.getUserLabels(),
    );
    const pending = this.countStore.pendingRefresh();
    if (pending) {
      await this.ensureHistoryRecovery();
      await this.scheduleHistoryAt(Math.max(Date.now() + 1000, pending.ready ? 0 : pending.due));
    }
    return counts;
  }

  private async listWithRetry(params: Parameters<MailManager['list']>[0]) {
    if (!this.driver) throw new Error('No driver available');

    return Effect.runPromise(withRetry(Effect.tryPromise(() => this.driver!.list(params))));
  }

  private async getWithRetry(threadId: string): Promise<IGetThreadResponse> {
    if (!this.driver) throw new Error('No driver available');

    return Effect.runPromise(withRetry(Effect.tryPromise(() => this.driver!.get(threadId))));
  }

  private getThreadKey(threadId: string) {
    return `${this.name}/${threadId}.json`;
  }

  async *streamThreads(folder: string) {
    let pageToken: string | null = null;
    let hasMore = true;

    while (hasMore) {
      // Rate limiting delay
      await new Promise((resolve) => setTimeout(resolve, 2000));

      const result = await this.listWithRetry({
        folder,
        maxResults: maxCount, // Smaller batches for streaming
        pageToken: pageToken || undefined,
      });

      // Stream each thread individually
      for (const thread of result.threads) {
        yield thread;
      }

      pageToken = result.nextPageToken;
      hasMore = pageToken !== null && shouldLoop;
    }
  }

  async dropTables() {
    console.log('Dropping tables');
    return this.sql`
        DROP TABLE IF EXISTS threads;`;
  }

  async deleteThread(id: string) {
    void this.sql`
      DELETE FROM threads WHERE thread_id = ${id};
    `;
    this.agent?.broadcastChatMessage({
      type: OutgoingMessageType.Mail_List,
      folder: 'bin',
    });
  }

  async reloadFolder(folder: string) {
    this.agent?.broadcastChatMessage({
      type: OutgoingMessageType.Mail_List,
      folder,
    });
  }

  async syncThread(params: { threadId: string; durable?: boolean }): Promise<ThreadSyncResult> {
    return this.withMailboxWork(async () => {
      const result = await this.importThread(params);
      // The provider has no such thread: mark only the thread, so reads stop importing it. Its
      // messages stay, as on IMAP they may have moved to another conversation.
      if (!result.success && result.reason === 'No latest message') {
        this.labelStore.markThreadGone(params.threadId);
        try {
          await this.agent?.broadcastChatMessage({
            type: OutgoingMessageType.Mail_Get,
            threadId: params.threadId,
          });
        } catch (error) {
          console.warn(`[syncThread] Failed to broadcast update for ${params.threadId}:`, error);
        }
      }
      return result;
    });
  }

  private async importThread({
    threadId,
    durable = false,
  }: {
    threadId: string;
    durable?: boolean;
  }): Promise<ThreadSyncResult> {
    if (this.name === 'general' || this.name.includes('aggregate')) {
      console.log(`[syncThread] Skipping sync for ${this.name} instance - thread ${threadId}`);
      return { success: true, threadId, broadcastSent: false };
    }

    if (this.syncThreadsInProgress.has(threadId)) {
      console.log(`[syncThread] Sync already in progress for thread ${threadId}, skipping...`);
      return { success: true, threadId, broadcastSent: false };
    }

    return Effect.runPromise(
      Effect.gen(this, function* () {
        console.log(`[syncThread] Starting sync for thread: ${threadId}`);

        const result: ThreadSyncResult = {
          success: false,
          threadId,
          broadcastSent: false,
        };

        // Setup driver if needed
        if (!this.driver) {
          yield* Effect.tryPromise(() => this.setupAuth()).pipe(
            Effect.tap(() => Effect.sync(() => console.log(`[syncThread] Setup auth completed`))),
            Effect.catchAll((error) => {
              console.error(`[syncThread] Failed to setup auth:`, error);
              return Effect.succeed(undefined);
            }),
          );
        }

        if (!this.driver) {
          console.error(`[syncThread] No driver available for thread ${threadId}`);
          result.success = false;
          result.reason = 'No driver available';
          return result;
        }

        this.syncThreadsInProgress.set(threadId, true);

        // Get thread data with retry
        const threadData = yield* Effect.tryPromise(() =>
          durable ? this.driver!.get(threadId) : this.getWithRetry(threadId),
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => console.log(`[syncThread] Retrieved thread data for ${threadId}`)),
          ),
          Effect.catchAll((error) => {
            if (unwrapGmailError(error) instanceof GmailQuotaDeferredError)
              console.log(`[syncThread] Put off by the Gmail allowance: ${threadId}`);
            else console.error(`[syncThread] Failed to get thread data for ${threadId}:`, error);
            return Effect.fail(
              new ThreadDataError(`Failed to get thread data for ${threadId}`, error),
            );
          }),
        );

        const latest = threadData.latest ?? threadData.messages.at(-1);

        if (!latest) {
          this.syncThreadsInProgress.delete(threadId);
          console.log(`[syncThread] Skipping thread ${threadId} - no latest message`);
          result.success = false;
          result.reason = 'No latest message';
          return result;
        }

        // Normalize received date
        const normalizedReceivedOn = yield* Effect.try({
          try: () => new Date(latest.receivedOn).toISOString(),
          catch: (error) =>
            new DateNormalizationError(`Failed to normalize date for ${threadId}`, error),
        }).pipe(
          Effect.catchAll((error) => {
            console.warn(
              `[syncThread] Date normalization failed for ${threadId}, using current date:`,
              error,
            );
            return Effect.succeed(new Date().toISOString());
          }),
        );

        result.normalizedReceivedOn = normalizedReceivedOn;
        const imported = threadData.messages.map((message) => ({
          id: message.id,
          labels: message.tags.map((tag) => tag.id),
          at: Date.parse(message.receivedOn),
        }));
        const [held] = this.ctx.storage.sql
          .exec('SELECT latest_received_on FROM threads WHERE thread_id = ?', threadId)
          .toArray();
        const woken = this.labelStore.wakesSnooze(
          threadId,
          imported,
          held ? Date.parse(String(held.latest_received_on)) : Infinity,
        );
        this.labelStore.importMessages(threadId, imported, threadData.providerHistoryId, true);
        if (woken) {
          this.labelStore.setSyntheticThreadLabels(threadId, [], ['SNOOZED']);
          yield* Effect.tryPromise(() => this.forgetWakeTimes([threadId])).pipe(
            Effect.catchAll((error) => {
              // The wake cron then brings it back to the inbox, which it already is in.
              console.warn(`[syncThread] Could not drop the wake time of ${threadId}:`, error);
              return Effect.succeed(undefined);
            }),
          );
        }

        // Store thread data in bucket
        yield* Effect.tryPromise(() =>
          this.env.THREADS_BUCKET.put(this.getThreadKey(threadId), JSON.stringify(threadData), {
            customMetadata: { threadId },
          }),
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() =>
              console.log(`[syncThread] Stored thread data in bucket for ${threadId}`),
            ),
          ),
          Effect.catchAll((error) => {
            console.error(
              `[syncThread] Failed to store thread data in bucket for ${threadId}:`,
              error,
            );
            return durable ? Effect.fail(error) : Effect.succeed(undefined);
          }),
        );

        // Update database
        yield* Effect.tryPromise(() =>
          Promise.resolve(this.sql`
          INSERT OR REPLACE INTO threads (
            id,
            thread_id,
            provider_id,
            latest_sender,
            latest_received_on,
            latest_subject,
            latest_label_ids,
            summary_json,
            updated_at
          ) VALUES (
            ${threadId},
            ${threadId},
            ${this.providerId},
            ${JSON.stringify(latest.sender)},
            ${normalizedReceivedOn},
            ${latest.subject},
            ${JSON.stringify(this.labelStore.threadLabels(threadId))},
            ${storedSummaryJson(threadData)},
            CURRENT_TIMESTAMP
          )
        `),
        ).pipe(
          Effect.tap(() =>
            Effect.sync(() => console.log(`[syncThread] Updated database for ${threadId}`)),
          ),
          Effect.catchAll((error) => {
            console.error(`[syncThread] Failed to update database for ${threadId}:`, error);
            return durable ? Effect.fail(error) : Effect.succeed(undefined);
          }),
        );

        // Broadcast update if agent exists
        this.contactStore.observe(
          threadData.messages.filter((message) => !message.isDraft),
          this.contactMailbox(),
        );
        if (this.agent) {
          yield* Effect.tryPromise(() =>
            this.agent!.broadcastChatMessage({
              type: OutgoingMessageType.Mail_Get,
              threadId,
            }),
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                result.broadcastSent = true;
                console.log(`[syncThread] Broadcasted update for ${threadId}`);
              }),
            ),
            Effect.catchAll((error) => {
              console.warn(`[syncThread] Failed to broadcast update for ${threadId}:`, error);
              return Effect.succeed(undefined);
            }),
          );
        } else {
          console.log(`[syncThread] No agent available for broadcasting ${threadId}`);
        }

        this.syncThreadsInProgress.delete(threadId);

        result.success = true;
        result.threadData = threadData;

        console.log(`[syncThread] Completed sync for thread: ${threadId}`, {
          success: result.success,
          broadcastSent: result.broadcastSent,
          hasLatestMessage: !!latest,
        });

        return result;
      }).pipe(
        Effect.catchAll((error) => {
          this.syncThreadsInProgress.delete(threadId);
          if (durable) return Effect.fail(error.cause ?? error);
          console.error(`[syncThread] Critical error syncing thread ${threadId}:`, error);
          return Effect.succeed({
            success: false,
            threadId,
            reason: error.message,
            broadcastSent: false,
          });
        }),
      ),
    );
  }

  async getThreadCount() {
    return this.countStore.threadCount();
  }

  async getFolderThreadCount(folder: string) {
    const count = this.sql`SELECT COUNT(*) FROM threads WHERE EXISTS (
      SELECT 1 FROM json_each(latest_label_ids) WHERE value = ${folder}
    )`;
    return count[0]['COUNT(*)'] as number;
  }

  async syncThreads(folder: string): Promise<FolderSyncResult> {
    // Skip sync for aggregate instances - they should only mirror primary operations
    if (this.name.includes('aggregate')) {
      console.log(`[syncThreads] Skipping sync for aggregate instance - folder ${folder}`);
      return {
        synced: 0,
        message: 'Skipped aggregate instance',
        folder,
        pagesProcessed: 0,
        totalThreads: 0,
        successfulSyncs: 0,
        failedSyncs: 0,
        broadcastSent: false,
      };
    }

    if (!this.driver) {
      console.error(`[syncThreads] No driver available for folder ${folder}`);
      return {
        synced: 0,
        message: 'No driver available',
        folder,
        pagesProcessed: 0,
        totalThreads: 0,
        successfulSyncs: 0,
        failedSyncs: 0,
        broadcastSent: false,
      };
    }

    if (this.foldersInSync.has(folder)) {
      console.log(`[syncThreads] Sync already in progress for folder ${folder}, skipping...`);
      return {
        synced: 0,
        message: 'Sync already in progress',
        folder,
        pagesProcessed: 0,
        totalThreads: 0,
        successfulSyncs: 0,
        failedSyncs: 0,
        broadcastSent: false,
      };
    }

    return Effect.runPromise(
      Effect.gen(this, function* () {
        console.log(`[syncThreads] Starting sync for folder: ${folder}`);

        const result: FolderSyncResult = {
          synced: 0,
          message: 'Sync completed',
          folder,
          pagesProcessed: 0,
          totalThreads: 0,
          successfulSyncs: 0,
          failedSyncs: 0,
          broadcastSent: false,
        };

        // Check thread count
        const threadCount = yield* Effect.tryPromise(() => this.getThreadCount()).pipe(
          Effect.tap((count) =>
            Effect.sync(() => console.log(`[syncThreads] Current thread count: ${count}`)),
          ),
          Effect.catchAll((error) => {
            console.warn(`[syncThreads] Failed to get thread count:`, error);
            return Effect.succeed(0);
          }),
        );

        if (threadCount >= maxCount && !shouldLoop) {
          console.log(`[syncThreads] Threads already synced (${threadCount}), skipping...`);
          result.message = 'Threads already synced';
          return result;
        }

        this.foldersInSync.set(folder, true);

        // Sync single thread function
        const syncSingleThread = (threadId: string) =>
          Effect.gen(this, function* () {
            yield* Effect.sleep(150); // Rate limiting delay
            const syncResult = yield* Effect.tryPromise(() => this.syncThread({ threadId })).pipe(
              Effect.tap(() =>
                Effect.sync(() =>
                  console.log(`[syncThreads] Successfully synced thread ${threadId}`),
                ),
              ),
              Effect.catchAll((error) => {
                console.error(`[syncThreads] Failed to sync thread ${threadId}:`, error);
                return Effect.succeed({
                  success: false,
                  threadId,
                  reason: error.message,
                  broadcastSent: false,
                });
              }),
            );

            if (syncResult.success) {
              result.successfulSyncs++;
            } else {
              result.failedSyncs++;
            }

            return syncResult;
          });

        // Main sync program
        let pageToken: string | null = null;
        let hasMore = true;

        while (hasMore) {
          result.pagesProcessed++;

          // Rate limiting delay between pages
          yield* Effect.sleep(1000);

          console.log(
            `[syncThreads] Processing page ${result.pagesProcessed} for folder ${folder}`,
          );

          const listResult = yield* Effect.tryPromise(() =>
            this.listWithRetry({
              folder,
              maxResults: maxCount,
              pageToken: pageToken || undefined,
            }),
          ).pipe(
            Effect.tap((listResult) =>
              Effect.sync(() => {
                console.log(
                  `[syncThreads] Retrieved ${listResult.threads.length} threads from page ${result.pagesProcessed}`,
                );
                result.totalThreads += listResult.threads.length;
              }),
            ),
            Effect.catchAll((error) => {
              console.error(`[syncThreads] Failed to list threads for folder ${folder}:`, error);
              return Effect.fail(
                new ThreadListError(`Failed to list threads for folder ${folder}`, error),
              );
            }),
          );

          // Process threads with controlled concurrency to avoid rate limits
          const threadIds = listResult.threads.map((thread) => thread.id);
          const syncEffects = threadIds.map(syncSingleThread);

          yield* Effect.all(syncEffects, { concurrency: 1, discard: true }).pipe(
            Effect.tap(() =>
              Effect.sync(() =>
                console.log(`[syncThreads] Completed page ${result.pagesProcessed}`),
              ),
            ),
            Effect.catchAll((error) => {
              console.error(
                `[syncThreads] Failed to process threads on page ${result.pagesProcessed}:`,
                error,
              );
              return Effect.succeed(undefined);
            }),
          );

          result.synced += listResult.threads.length;
          pageToken = listResult.nextPageToken;
          hasMore = pageToken !== null && shouldLoop;
        }

        // Broadcast completion if agent exists
        if (this.agent) {
          yield* Effect.tryPromise(() =>
            this.agent!.broadcastChatMessage({
              type: OutgoingMessageType.Mail_List,
              folder,
            }),
          ).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                result.broadcastSent = true;
                console.log(`[syncThreads] Broadcasted completion for folder ${folder}`);
              }),
            ),
            Effect.catchAll((error) => {
              console.warn(
                `[syncThreads] Failed to broadcast completion for folder ${folder}:`,
                error,
              );
              return Effect.succeed(undefined);
            }),
          );
        } else {
          console.log(`[syncThreads] No agent available for broadcasting folder ${folder}`);
        }

        this.foldersInSync.delete(folder);

        console.log(`[syncThreads] Completed sync for folder: ${folder}`, {
          synced: result.synced,
          pagesProcessed: result.pagesProcessed,
          totalThreads: result.totalThreads,
          successfulSyncs: result.successfulSyncs,
          failedSyncs: result.failedSyncs,
          broadcastSent: result.broadcastSent,
        });

        return result;
      }).pipe(
        Effect.catchAll((error) => {
          this.foldersInSync.delete(folder);
          console.error(`[syncThreads] Critical error syncing folder ${folder}:`, error);
          return Effect.succeed({
            synced: 0,
            message: `Sync failed: ${error.message}`,
            folder,
            pagesProcessed: 0,
            totalThreads: 0,
            successfulSyncs: 0,
            failedSyncs: 0,
            broadcastSent: false,
          });
        }),
      ),
    );
  }

  async inboxRag(query: string, scope: AiScope) {
    if (!this.env.AUTORAG_ID) {
      console.warn('[inboxRag] AUTORAG_ID not configured - RAG search disabled');
      return { result: 'Not enabled', data: [] };
    }

    // Never the query: it is the person's own words about their mail.
    console.log(`[inboxRag] Executing AI search with parameters:`, {
      max_num_results: 3,
      score_threshold: 0.3,
      folder_filter: `${this.name}/`,
    });

    // AI Search runs through its instance's own gateway; this line says whose search it was.
    logAiCall(scope, 'inboxSearch');
    const answer = await this.env.AI.autorag(this.env.AUTORAG_ID).aiSearch({
      query: query,
      //   rewrite_query: true,
      max_num_results: 3,
      ranking_options: {
        score_threshold: 0.3,
      },
      //   stream: true,
      // Everything under this mailbox's folder, subfolders too, and nothing outside it:
      // https://developers.cloudflare.com/ai-search/how-to/multitenancy/
      filters: {
        type: 'and',
        filters: [
          { type: 'gte', key: 'folder', value: `${this.name}/` },
          { type: 'lt', key: 'folder', value: `${this.name}0` },
        ],
      },
    });

    return { result: answer.response, data: answer.data };
  }

  async searchThreads(params: {
    scope: AiScope;
    query: string;
    folder?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string;
  }) {
    const { scope, query, folder = 'inbox', maxResults = 50, labelIds = [], pageToken } = params;

    if (!this.driver) {
      throw new Error('No driver available');
    }

    // Create parallel Effect operations
    const ragEffect = Effect.tryPromise(() =>
      this.inboxRag(query, scope).then((rag) => {
        const ids = rag.data
          .map((d) => d.attributes.threadId)
          .filter((id): id is string => typeof id === 'string' && id !== '');
        return ids.slice(0, maxResults);
      }),
    ).pipe(
      // Inbox RAG only adds results; the provider search below still answers.
      Effect.catchAll((error) => {
        logError('inbox rag search', error, undefined, { id: this.name, org: scope.orgId });
        return Effect.succeed([]);
      }),
    );

    const genQueryEffect = Effect.tryPromise(() =>
      generateText({
        model: modelFor('searchQuery', scope),
        system: searchAssistantSystemPrompt(
          mailProvider(this.providerId).capabilities.searchSyntax,
        ),
        prompt: params.query,
      }).then((response) => response.text),
    ).pipe(
      // Without a built query, the user's own words still search.
      Effect.catchAll((error) => {
        logError('build search query', error, undefined, { id: this.name, org: scope.orgId });
        return Effect.succeed(query);
      }),
    );

    const genQueryResult = await Effect.runPromise(genQueryEffect);

    let incomplete: boolean | undefined;
    const rawEffect = Effect.tryPromise(() =>
      this.driver!.list({
        folder,
        query: genQueryResult,
        labelIds,
        maxResults,
        pageToken,
      }).then((r) => {
        incomplete = r.incomplete;
        return r.threads.map((t) => t.id);
      }),
    );

    const effects: Effect.Effect<string[], unknown>[] = [rawEffect];
    if (this.env.AUTORAG_ID) effects.unshift(ragEffect);

    // Run both in parallel and wait for results
    const results = await Effect.runPromise(Effect.all(effects, { concurrency: 'unbounded' }));
    if (this.env.AUTORAG_ID) {
      const [ragIds, rawIds] = results;

      // Return InboxRag results if found, otherwise fallback to raw
      if (ragIds.length > 0) {
        return {
          threadIds: ragIds,
          source: 'autorag' as const,
        };
      }

      return {
        threadIds: rawIds,
        source: 'raw' as const,
        nextPageToken: pageToken,
        incomplete,
      };
    }
    const [rawIds] = results;
    return {
      threadIds: rawIds,
      source: 'raw' as const,
      nextPageToken: pageToken,
      incomplete,
    };
  }

  normalizeFolderName(folderName: string) {
    if (folderName === 'bin') return 'trash';
    return folderName;
  }

  async getThreadsFromDB(params: {
    labelIds?: string[];
    folder?: string;
    q?: string;
    maxResults?: number;
    pageToken?: string;
  }): Promise<IGetThreadsResponse> {
    const { labelIds = [], q, maxResults = 50, pageToken } = params;
    let folder = params.folder ?? 'inbox';

    try {
      folder = this.normalizeFolderName(folder);
      // TODO: Sometimes the DO storage is resetting
      //   const folderThreadCount = (await this.count()).find((c) => c.label === folder)?.count;
      //   const currentThreadCount = await this.getThreadCount();

      //   if (folderThreadCount && folderThreadCount > currentThreadCount && folder) {
      //     this.ctx.waitUntil(this.syncThreads(folder));
      //   }

      // Which filters apply. These are tags only - never SQL. Every query below binds its
      // values through the parameterized `this.sql` template.
      const whereConditions: ('folder' | 'labels' | 'q' | 'cursor')[] = [];
      if (folder) whereConditions.push('folder');
      if (labelIds.length > 0) whereConditions.push('labels');
      if (q) whereConditions.push('q');
      if (pageToken) whereConditions.push('cursor');

      // Execute query based on conditions
      let result;

      if (whereConditions.length === 0) {
        // No conditions
        result = this.sql`
            SELECT id, latest_received_on
            FROM threads
            ORDER BY latest_received_on DESC
            LIMIT ${maxResults}
          `;
      } else if (whereConditions.length === 1) {
        // Single condition
        const condition = whereConditions[0];
        if (condition === 'cursor') {
          const cursorValue = pageToken!;
          result = this.sql`
              SELECT id, latest_received_on
              FROM threads
              WHERE latest_received_on < ${cursorValue}
              ORDER BY latest_received_on DESC
              LIMIT ${maxResults}
            `;
        } else if (folder) {
          // Folder condition
          result = this.ctx.storage.sql
            .exec(
              `SELECT id, latest_received_on FROM threads WHERE ${IN_FOLDER_SQL}
               ORDER BY latest_received_on DESC LIMIT ?2`,
              folder.toUpperCase(),
              maxResults,
            )
            .toArray();
        } else {
          // Single label condition
          const labelId = labelIds[0];
          result = this.sql`
              SELECT id, latest_received_on
              FROM threads
              WHERE EXISTS (
                SELECT 1 FROM json_each(latest_label_ids) WHERE value = ${labelId}
              )
              ORDER BY latest_received_on DESC
              LIMIT ${maxResults}
            `;
        }
      } else {
        // Multiple conditions - handle combinations
        if (folder && labelIds.length === 0 && pageToken) {
          // Folder + cursor
          result = this.ctx.storage.sql
            .exec(
              `SELECT id, latest_received_on FROM threads WHERE ${IN_FOLDER_SQL}
               AND latest_received_on < ?3 ORDER BY latest_received_on DESC LIMIT ?2`,
              folder.toUpperCase(),
              maxResults,
              pageToken,
            )
            .toArray();
        } else if (labelIds.length === 1 && pageToken && !folder) {
          // Single label + cursor
          const labelId = labelIds[0];
          result = this.sql`
              SELECT id, latest_received_on
              FROM threads
              WHERE EXISTS (
                SELECT 1 FROM json_each(latest_label_ids) WHERE value = ${labelId}
              ) AND latest_received_on < ${pageToken}
              ORDER BY latest_received_on DESC
              LIMIT ${maxResults}
            `;
        } else {
          // Every label asked for, in the folder if there is one.
          result = this.ctx.storage.sql
            .exec(
              `SELECT id, latest_received_on FROM threads WHERE ${folder ? IN_FOLDER_SQL : '?1 = ?1'}
               AND NOT EXISTS (SELECT 1 FROM json_each(?3) WHERE value NOT IN (
                 SELECT value FROM json_each(latest_label_ids)))
               AND (?4 = '' OR latest_received_on < ?4)
               ORDER BY latest_received_on DESC LIMIT ?2`,
              folder.toUpperCase(),
              maxResults,
              JSON.stringify(labelIds),
              pageToken ?? '',
            )
            .toArray();
        }
      }

      if (result?.length) {
        const threads = result.map((row) => ({
          id: String(row.id),
          historyId: null,
        }));

        // Use latest_received_on for pagination cursor
        const nextPageToken =
          threads.length === maxResults && result.length > 0
            ? String(result[result.length - 1].latest_received_on)
            : null;

        return {
          threads,
          nextPageToken,
        };
      }
      return {
        threads: [],
        nextPageToken: '',
      };
    } catch (error) {
      console.error('Failed to get threads from database:', error);
      throw error;
    }
  }

  async modifyThreadLabelsByName(
    threadId: string,
    addLabelNames: string[],
    removeLabelNames: string[],
  ) {
    try {
      if (!this.driver) {
        throw new Error('No driver available');
      }

      // Get all user labels to map names to IDs
      const userLabels = await this.getUserLabels();
      const labelMap = new Map(userLabels.map((label) => [label.name.toLowerCase(), label.id]));

      // Convert label names to IDs
      const addLabelIds: string[] = [];
      const removeLabelIds: string[] = [];

      // Process add labels
      for (const labelName of addLabelNames) {
        const labelId = labelMap.get(labelName.toLowerCase());
        if (labelId) {
          addLabelIds.push(labelId);
        } else {
          console.warn(`Label "${labelName}" not found in user labels`);
        }
      }

      // Process remove labels
      for (const labelName of removeLabelNames) {
        const labelId = labelMap.get(labelName.toLowerCase());
        if (labelId) {
          removeLabelIds.push(labelId);
        } else {
          console.warn(`Label "${labelName}" not found in user labels`);
        }
      }

      // Call the existing function with IDs
      return isDurableLabelMutation(addLabelIds, removeLabelIds)
        ? this.setThreadLabels([threadId], addLabelIds, removeLabelIds)
        : this.modifyThreadLabelsInDB(threadId, addLabelIds, removeLabelIds);
    } catch (error) {
      console.error('Failed to modify thread labels by name:', error);
      throw error;
    }
  }

  /**
   * Applies AI-chosen labels so they persist across re-imports and later label changes:
   * - Gmail: real Gmail labels, through the durable label outbox.
   * - IMAP: keyword tags on the server (never a folder move); labels the server can't
   *   store as keywords are kept by the app instead.
   * - Anything else (Outlook): kept by the app.
   */
  async applyAiLabels(threadId: string, addLabels: string[], removeLabels: string[]) {
    const add = [...new Set(addLabels)];
    const remove = [...new Set(removeLabels)].filter((label) => !add.includes(label));
    if (!add.length && !remove.length) return { success: true, threadId };
    if (!this.driver) await this.setupAuth();
    const driver = this.driver;
    if (!driver) throw new Error('No driver available');

    let appAdd = add;
    if (driver.batchModifyMessageLabels) {
      const durableAdd = add.filter((label) => isDurableLabelMutation([label], []));
      const durableRemove = remove.filter((label) => isDurableLabelMutation([label], []));
      if (durableAdd.length || durableRemove.length)
        await this.setThreadLabels([threadId], durableAdd, durableRemove);
      appAdd = add.filter((label) => !durableAdd.includes(label));
    } else if (driver.applyTagLabels) {
      const { unsupported } = await driver.applyTagLabels([threadId], add, remove);
      const stored = add.filter((label) => !unsupported.includes(label));
      await this.hydrateMessageLabels(threadId);
      for (const row of this.ctx.storage.sql.exec(
        'SELECT message_id FROM mail_message_labels WHERE thread_id = ?',
        threadId,
      ))
        this.labelStore.applyProviderLabels(String(row.message_id), stored, remove);
      appAdd = add.filter((label) => unsupported.includes(label));
      await this.afterImapMutation();
    }
    // Removal also clears any app-kept copy, whichever store held the label.
    this.labelStore.setAppThreadLabels(threadId, appAdd, remove);
    this.refreshThreadLabels(threadId);
    this.invalidateSearches();
    await this.agent?.broadcastChatMessage({ type: OutgoingMessageType.Mail_Get, threadId });
    return { success: true, threadId, appKept: appAdd };
  }

  /**
   * Overrides a thread's inbox category on providers without native categories (IMAP).
   * The thread is re-imported on the next sync pass, which is scheduled right away.
   */
  async setThreadCategory(
    threadId: string,
    category: 'personal' | 'promotions' | 'updates',
    source: 'ai' | 'user' = 'ai',
  ) {
    if (!this.driver) await this.setupAuth();
    if (!this.driver?.setThreadCategory) return { success: false, reason: 'unsupported' as const };
    const changed = await this.driver.setThreadCategory(threadId, category, source);
    if (changed) await this.afterImapMutation();
    return { success: true, changed };
  }

  async modifyThreadLabelsInDB(threadId: string, addLabels: string[], removeLabels: string[]) {
    try {
      // Get current labels
      const result = this.sql`
        SELECT latest_label_ids
        FROM threads
        WHERE thread_id = ${threadId}
        LIMIT 1
      `;

      if (!result || result.length === 0) {
        throw new Error(`Thread ${threadId} not found in database`);
      }

      let currentLabels: string[];
      try {
        currentLabels = JSON.parse(String(result[0].latest_label_ids || '[]')) as string[];
      } catch (error) {
        console.error(`Invalid JSON in latest_label_ids for thread ${threadId}:`, error);
        currentLabels = [];
      }

      // Apply label modifications
      this.labelStore.importSyntheticThreadLabels(threadId, currentLabels);
      this.labelStore.setSyntheticThreadLabels(
        threadId,
        addLabels.filter(isSyntheticLabel),
        removeLabels.filter(isSyntheticLabel),
      );
      let updatedLabels = [...currentLabels];

      // Remove labels
      if (removeLabels.length > 0) {
        updatedLabels = updatedLabels.filter((label) => !removeLabels.includes(label));
      }

      // Add labels (avoid duplicates)
      if (addLabels.length > 0) {
        for (const label of addLabels) {
          if (!updatedLabels.includes(label)) {
            updatedLabels.push(label);
          }
        }
      }

      const storedMessages = this.ctx.storage.sql
        .exec('SELECT message_id FROM mail_message_labels WHERE thread_id = ? LIMIT 1', threadId)
        .toArray();
      if (storedMessages.length) {
        updatedLabels = updatedLabels.filter((label) => label !== 'UNREAD');
        if (this.labelStore.threadLabels(threadId).includes('UNREAD')) updatedLabels.push('UNREAD');
      }

      // Update the database
      void this.sql`
        UPDATE threads
        SET latest_label_ids = ${JSON.stringify(updatedLabels)},
            updated_at = CURRENT_TIMESTAMP
        WHERE thread_id = ${threadId}
      `;

      await this.agent?.broadcastChatMessage({
        type: OutgoingMessageType.Mail_Get,
        threadId,
      });

      return {
        success: true,
        threadId,
        previousLabels: currentLabels,
        updatedLabels,
      };
    } catch (error) {
      console.error('Failed to modify thread labels in database:', error);
      throw error;
    }
  }

  async getThreadFromDB(id: string, includeDrafts: boolean = false): Promise<IGetThreadResponse> {
    this.historyStore.activate(Date.now());
    try {
      const result = this.sql`
          SELECT
            id,
            thread_id,
            provider_id,
            latest_sender,
            latest_received_on,
            latest_subject,
            latest_label_ids,
            created_at,
            updated_at
          FROM threads
          WHERE thread_id = ${id}
          LIMIT 1
        `;

      // Importing only while the thread isn't marked gone.
      const startImport = async () =>
        this.labelStore.isThreadDeleted(id) ? undefined : this.ensureCachedThreadImport(id);
      if (!result || result.length === 0) {
        const importing = await startImport();
        return {
          messages: [],
          latest: undefined,
          hasUnread: false,
          totalReplies: 0,
          labels: [],
          ...importing,
        } satisfies IGetThreadResponse;
      }
      const row = result[0] as { latest_label_ids: string };
      const storedThread = await this.env.THREADS_BUCKET.get(this.getThreadKey(id));
      const importing = storedThread ? undefined : await startImport();

      const cachedThread = storedThread
        ? (JSON.parse(await storedThread.text()) as IGetThreadResponse)
        : undefined;
      let messages: ParsedMessage[] = cachedThread?.messages ?? [];

      const store = this.labelStore;
      if (cachedThread) await this.hydrateMessageLabels(id, cachedThread);
      const held = this.outboxStore.draftMessagesHeld();
      messages = messages
        .filter((message) => !store.isDeleted(message.id))
        .filter((message) => !message.isDraft || !held.has(message.id))
        .map((message) => {
          const labels = store.messageLabels(message.id);
          return labels
            ? {
                ...message,
                unread: labels.includes('UNREAD'),
                tags: labels.map(
                  (label) =>
                    message.tags.find((tag) => tag.id === label) ?? {
                      id: label,
                      name: label,
                      type: 'system',
                    },
                ),
              }
            : message;
        });

      const isLatestDraft = messages.some((e) => e.isDraft === true);

      if (!includeDrafts) {
        messages = messages.filter((e) => e.isDraft !== true);
      }

      const latestLabelIds = messages.length
        ? store.threadLabels(id)
        : JSON.parse(row.latest_label_ids || '[]');

      return {
        messages,
        latest: messages.findLast((e) => e.isDraft !== true),
        hasUnread: latestLabelIds.includes('UNREAD'),
        totalReplies: messages.filter((e) => e.isDraft !== true).length,
        labels: latestLabelIds.map((id: string) => ({ id, name: id })),
        isLatestDraft,
        ...importing,
      } satisfies IGetThreadResponse;
    } catch (error) {
      console.error('Failed to get thread from database:', error);
      throw error;
    }
  }

  private async ensureCachedThreadImport(id: string) {
    // Only a cache miss needs provider initialization; normal reads stay local.
    if (!this.driver) await this.setupAuth();
    if (this.driver?.getMailboxHistoryId) {
      this.historyStore.ensureImport(id);
      await this.ensureHistoryRecovery();
      await this.scheduleHistorySoon();
    } else {
      const queued = await this.getQueues('callback', 'syncThread');
      if (!queued.some((item) => (item.payload as { threadId?: string })?.threadId === id)) {
        await this.queue('syncThread', { threadId: id });
      }
    }
    return { importing: true, ...(this.historyStore.importBlocked(id) && { importBlocked: true }) };
  }

  async unsnoozeThreadsHandler(payload: ISnoozeBatch) {
    const { connectionId, threadIds } = payload;
    try {
      if (!this.driver) {
        await this.setupAuth();
      }

      // Binned or replied to since: only drop its wake time, never pull it back to the inbox.
      const snoozed = threadIds.filter((id) =>
        this.labelStore.threadLabels(id).includes('SNOOZED'),
      );
      if (snoozed.length) await this.modifyLabels(snoozed, ['INBOX'], ['SNOOZED']);
      const ended = threadIds.filter((id) => !snoozed.includes(id));
      if (ended.length) await this.forgetWakeTimes(ended);
    } catch (error) {
      console.error('[AGENT][unsnoozeThreadsHandler] Failed', { connectionId, threadIds, error });
      throw error;
    }
  }

  async listThreads(params: {
    folder: string;
    query?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string;
  }) {
    this.historyStore.activate(Date.now());
    return await this.getThreadsFromDB(params);
  }

  async list(params: {
    folder: string;
    query?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string;
  }) {
    this.historyStore.activate(Date.now());
    return await this.getThreadsFromDB(params);
  }

  //   async get(id: string, includeDrafts: boolean = false) {
  //     if (!this.driver) {
  //       throw new Error('No driver available');
  //     }
  //     return await this.getThreadFromDB(id, includeDrafts);
  //   }
}

const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = '[0-9a-f-]{36}';
/** How long a chat switch waits for a running reply to stop and be saved. */
const SWITCH_WAIT_MS = 10_000;
/** Most model steps (tool calls and their answers) in one assistant reply. */
const ASSISTANT_MAX_STEPS = 10;
const chatContext = z.object({
  threadId: z.string().nullish(),
  currentFolder: z.string().nullish(),
  currentFilter: z.string().nullish(),
});

export class ZeroAgent extends AIChatAgent<ZeroEnv> {
  private conversationStore?: ConversationStore;

  // A method, not a getter: the agents framework reads prototype getters in its constructor.
  private conversations() {
    if (this.conversationStore) return this.conversationStore;
    const store = new ConversationStore(this.sql.bind(this));
    // Chats from before conversation history existed become its first entry.
    if (!store.getState('current_conversation') && this.messages.length) {
      store.save(store.currentId(), this.messages);
    }
    return (this.conversationStore = store);
  }

  /** Mirrors every save of the open chat into its conversation record. */
  override async persistMessages(...args: Parameters<AIChatAgent<ZeroEnv>['persistMessages']>) {
    await super.persistMessages(...args);
    this.cleanUpRemovedConversations(this.conversations().mirror(this.messages));
  }

  /** The library's chat-clear teardown: the tab has emptied the transcript after a switch. */
  protected override resetTurnState() {
    super.resetTurnState();
    this.conversations().cleared();
  }

  /** Conversation history: list, start new, reopen, delete. */
  override async onRequest(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const route = pathname.match(new RegExp(`/conversations(?:/(new|${UUID}))?(?:/(open))?$`));
    if (!route) return super.onRequest(request);

    const [, target, action] = route;
    const method = request.method;
    if (method === 'GET' && !target) {
      return Response.json({
        currentId: this.conversations().currentId(),
        conversations: this.conversations().list(),
        // A chat open since before the ai 7 upgrade; the client starts a new one.
        legacyOpenChat: this.messages.some(isV4Message),
      });
    }
    if (method === 'POST' && target === 'new') {
      await this.leaveConversation();
      this.conversations().startNew();
      return Response.json({ ok: true });
    }
    if (method === 'POST' && target && action === 'open') {
      const messages = await this.conversations().get(target);
      if (!messages) return new Response('Not Found', { status: 404 });
      await this.leaveConversation();
      this.conversations().setCurrent(target);
      return Response.json({ messages });
    }
    if (method === 'DELETE' && target && target !== 'new' && !action) {
      if (target === this.conversations().currentId()) {
        await this.leaveConversation();
        this.conversations().startNew();
      }
      const removed = this.conversations().delete(target);
      if (removed === undefined) return new Response('Not Found', { status: 404 });
      this.cleanUpRemovedConversations([removed]);
      return Response.json({ ok: true });
    }
    return new Response('Method Not Allowed', { status: 405 });
  }

  /**
   * Stops a running reply and lets the library save what was written so far into the chat
   * being left; then the mirror pauses until the tab clears the transcript.
   */
  private async leaveConversation() {
    this.abortAllRequests('conversation switched');
    if (!(await this.waitUntilStable({ timeout: SWITCH_WAIT_MS })))
      console.warn('[chat] a reply was still stopping at a chat switch; its tail is not saved');
    this.conversations().leave();
  }

  private referencedAttachments() {
    return referencedAttachmentIds(
      this.name,
      ...this.conversations().allMessagesJson(),
      JSON.stringify(this.messages),
    );
  }

  /** Deletes attachments that only the removed conversations referenced. */
  private cleanUpRemovedConversations(removedMessagesJson: string[]) {
    if (removedMessagesJson.length === 0) return;
    const candidates = referencedAttachmentIds(this.name, ...removedMessagesJson);
    if (candidates.size === 0) return;
    const stillUsed = this.referencedAttachments();
    const ids = [...candidates].filter((id) => !stillUsed.has(id));
    void deleteAttachments(this.name, ids).catch((error: unknown) =>
      console.warn('[chat-attachments] cleanup failed', error),
    );
  }

  /** At most daily: deletes uploads no conversation references (e.g. never sent). */
  private maybeSweepAttachments() {
    const last = Number(this.conversations().getState('attachments_swept_at') ?? 0);
    if (Date.now() - last < DAY_MS) return;
    this.conversations().setState('attachments_swept_at', String(Date.now()));
    void sweepOrphanedAttachments(this.name, this.referencedAttachments(), DAY_MS).catch(
      (error: unknown) => console.warn('[chat-attachments] sweep failed', error),
    );
  }

  /** Closed while the mailbox changes hands: neither holder may read or write the other's chats. */
  override async fetch(request: Request) {
    if (await isHeld(this.ctx.storage))
      return new Response('This mailbox is moving', { status: 503 });
    return super.fetch(request);
  }

  /** The mailbox is about to move from `hold.userId`: closes their tabs and archives their chats. */
  async holdChats(hold: ChatHold) {
    // Scheduled first, so a hold never outlives a process that dies here.
    await this.schedule(SETTLE_AFTER_SECONDS, 'settleChats', hold);
    await holdChat(this.ctx.storage, hold);
    for (const tab of this.getConnections()) tab.close(1012, 'This mailbox is moving');
    await this.leaveConversation();
    await archiveChats(hold.userId, this.name, hold.id, this.conversations().allMessagesJson());
  }

  /** The move ended, or its process died: see settleHold. Retried until it works. */
  async settleChats(hold: ChatHold) {
    try {
      await settleHold(this.ctx.storage, this.name, hold, () => this.clearChatData());
    } catch (error) {
      logError('chat hold', error, undefined, { id: this.name });
      await this.schedule(SETTLE_AFTER_SECONDS, 'settleChats', hold);
    }
  }

  /** Called when the mailbox is removed: drops all chat history and attachments. */
  async clearChatData() {
    await deleteAllAttachments(this.name);
    await this.destroy();
  }

  /** Tells the mailbox how many app tabs are open, so IMAP push runs only while used. */
  override onConnect() {
    this.reportPresence();
  }

  override onClose(connection: Connection) {
    this.reportPresence(connection.id);
  }

  private reportPresence(closing?: string) {
    if (this.name.includes('aggregate')) return;
    const count = [...this.getConnections()].filter((c) => c.id !== closing).length;
    const connectionId = this.name;
    const mailbox = this.env.ZERO_DRIVER.get(this.env.ZERO_DRIVER.idFromName(connectionId));
    this.ctx.waitUntil(
      mailbox.setClientPresence(connectionId, count).catch((error: unknown) =>
        console.warn('[presence] report failed', {
          connectionId,
          error: error instanceof Error ? error.message : String(error),
        }),
      ),
    );
  }

  /** Mail sync notices for the app's open tabs (see ./types). */
  broadcastChatMessage(message: OutgoingMessage, exclude?: string[]) {
    this.broadcast(JSON.stringify(message), exclude);
  }

  /** Streams the assistant's reply: the chat model on Cloudflare, with this mailbox's tools. */
  override async onChatMessage(
    _onFinish: Parameters<AIChatAgent<ZeroEnv>['onChatMessage']>[0],
    options?: OnChatMessageOptions,
  ) {
    this.maybeSweepAttachments();
    const connectionId = this.name;
    const messages = [...this.messages];
    const context = chatContext.parse(options?.body ?? {});
    // The chat shows `errors.<reason>` from the client's messages; the cause is logged here.
    let scope: AiScope | undefined;
    const onError = (error: unknown) => {
      if (error instanceof ReasonError) return error.reason;
      logError('assistant chat', error, undefined, { id: connectionId, org: scope?.orgId });
      return aiErrorReason(error);
    };
    const stream = createUIMessageStream({
      execute: async ({ writer }) => {
        scope = await startMailboxAi(connectionId);
        const other = await otherMailboxTools(scope);
        const result = streamText({
          model: modelFor('assistant', scope),
          system: await assistantSystem(scope, messages, context),
          messages: await convertToModelMessages(
            await Promise.all(messages.map((m) => resolveFilesForModel(connectionId, m))),
          ),
          tools: chatTools({ ...(await tools(scope, { serverRag: true })), ...other.tools }),
          toolApproval: other.toolApproval,
          stopWhen: isStepCount(ASSISTANT_MAX_STEPS),
          abortSignal: options?.abortSignal,
        });
        writer.merge(result.toUIMessageStream({ onError }));
      },
      onError,
    });
    return createUIMessageStreamResponse({ stream });
  }
}
