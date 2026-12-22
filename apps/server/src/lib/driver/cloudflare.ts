/**
 * MailManager for mailboxes hosted by us on Cloudflare (`providerId = 'cloudflare'`).
 *
 * There is no remote mail server. The mailbox behaves like a minimal IMAP server toward the
 * same ImapIndexStore the IMAP driver uses (DO SQLite): fixed system folders, UIDs from each
 * folder's `uidNext`, flags for read/star/important and keywords for labels. Raw messages
 * live in R2 for good (not a cache).
 *
 * - Inbound: the Email Routing handler stores nothing itself; it hands the raw message to the
 *   mailbox's ZeroDriver DO, which calls `deliver()`. Push only: no polling, no history.
 * - Outbound: `MailTransport` (Cloudflare Email Sending by default), behind a per-mailbox
 *   daily cap; delivery problems are reported through `onDeliveryProblem`.
 */
import {
  MailSendError,
  NOT_SENT,
  TRY_AGAIN,
  type IGetThreadResponse,
  type IGetThreadsResponse,
  type MailManager,
  type MailTransport,
  type SendFate,
  type ManagerConfig,
  type ParsedDraft,
  type ThreadBrief,
} from './types';
import {
  ImapIndexStore,
  headersFromBlock,
  normalizeMessageId,
  stableId,
  type ParsedHeaders,
  type SearchIndexFields,
  type StoredMessage,
} from '../imap/imap-store';
import {
  evaluateSearchQuery,
  matchSearchTerm,
  parseSearchQueryLenient,
  splitSearchTerm,
} from '../mail-search-query';
import {
  attachmentPayload,
  listedAttachments,
  parseRawMessage,
  toParsedMessage,
} from '../imap/message';
import {
  isKeywordLabel,
  keywordForName,
  keywordFromLabelId,
  keywordLabelId,
} from '../imap/keywords';
import { addressOf, buildDraftMime, buildOutgoingMime, senderOf } from './outgoing-mime';
import type { DeleteAllSpamResponse, IOutgoingMessage, Label } from '../../types';
import { hasFlag, LOCAL_LABEL_TERMS, messageTags } from '../imap/message-tags';
import { SYSTEM_FOLDER_LABELS, type SystemFolderLabel } from '../imap/folders';
import type { ExtraAddress } from '../cloudflare-mail/extra-addresses';
import type { MailboxStatus } from '../cloudflare-mail/mailboxes';
import { sanitizeContext, StandardizedError } from './errors';
import type { MailCategory } from '../imap/categorize';
import { emailAddresses } from '../imap/categorize';
import { byLabels } from '../mail-search-overlay';
import { hostedSearchSql } from './hosted-search';
import type { CreateDraftData } from '../schemas';
import { logError, scrub } from '../log-error';
import { toText } from '../imap/preview';
import type { SendPool } from '../usage';

export interface BlobStore {
  get(key: string): Promise<Uint8Array | null>;
  put(key: string, value: Uint8Array): Promise<void>;
  delete(key: string): Promise<void>;
}

/** What a failed send did with the email; an error that doesn't say may have sent it. */
const fateOf = (error: unknown): SendFate =>
  error instanceof MailSendError ? error.fate : { is: 'maybeSent' };

/** Of `tried` recipients, those a failed send never reached; none when that is unclear. */
const unsentOf = (fate: SendFate, tried: number) => {
  if (fate.is === 'partly') return fate.rest === 'notSent' ? tried - fate.reached.length : 0;
  return fate.is === 'maybeSent' ? 0 : tried;
};

/** The tenant record of a hosted mailbox (see mail0_hosted_mailbox). */
export interface HostedMailboxSettings {
  connectionId: string;
  address: string;
  displayName?: string | null;
  /** The mailbox's status now (null: no record), read each time, never cached. */
  readStatus: () => Promise<MailboxStatus | null>;
  /** The addresses it has beside `address`, read each time, never cached. */
  extraAddresses?: () => Promise<ExtraAddress[]>;
  /** Where this mailbox's sends are counted and capped (lib/usage). */
  sendPool: SendPool;
  /** A send failed for a reason that counts against the sender (bounce, complaint, ...). */
  onDeliveryProblem?: (code: string) => Promise<void>;
  /** `recipients` of the message `messageId` were sent: the count the pool kept, for billing. */
  onSent?: (recipients: number, messageId: string) => Promise<void>;
  /**
   * Recipients that are hosted mailboxes here. Email Routing drops Email Sending mail addressed
   * to its own routed addresses, so they are handed the message directly.
   */
  local?: {
    /** Delivers to the hosted ones among `recipients` and returns them. */
    deliver: (recipients: string[], raw: Uint8Array) => Promise<string[]>;
    /** The ones `deliver` would take, without delivering. */
    recipients: (recipients: string[]) => Promise<string[]>;
  };
  searchBackfill: SearchBackfillLimits;
  /** Keyword index over message text (FTS5), off when absent. */
  fullText?: { bodyMaxChars: number };
  /** Senders of mail filed by us, not people (see MailManager.automatedSenders). */
  automatedSenders?: string[];
}

/** Bounds on the search-field backfill, which reads stored messages from the blob store. */
export interface SearchBackfillLimits {
  /** Messages read per pass. */
  batch: number;
  /** Least time between passes; with `batch`, the most reads per interval. */
  intervalMs: number;
  /** Passes that retry a batch with unreadable messages before skipping them. */
  attempts: number;
}

/** What a hosted mailbox's provider supplies the driver: everything but the record itself. */
export type HostedMailboxHooks = Pick<
  HostedMailboxSettings,
  | 'readStatus'
  | 'extraAddresses'
  | 'onDeliveryProblem'
  | 'local'
  | 'sendPool'
  | 'onSent'
  | 'searchBackfill'
  | 'fullText'
  | 'automatedSenders'
>;

/** Refuses a send from a mailbox that is suspended, or whose record is gone (fails closed). */
export const assertSendable = (status: MailboxStatus | null) => {
  if (status === null)
    throw new MailSendError('This mailbox no longer exists', 'E_MAILBOX_MISSING', NOT_SENT);
  if (status === 'pending')
    throw new MailSendError(
      'This mailbox sends once its domain is live',
      'E_MAILBOX_PENDING',
      NOT_SENT,
    );
  if (status !== 'active')
    throw new MailSendError(
      'Sending is suspended for this mailbox',
      'E_MAILBOX_SUSPENDED',
      NOT_SENT,
    );
};

export interface CloudflareDriverDeps {
  blobs: BlobStore;
  transport: MailTransport;
}

/** Codes that say something about the sender's behaviour rather than our infrastructure. */
export const SENDER_PROBLEM_CODES = new Set([
  'E_RECIPIENT_SUPPRESSED',
  'E_DELIVERY_FAILED',
  'E_RECIPIENT_NOT_ALLOWED',
]);

const FOLDERS: Record<SystemFolderLabel, string> = {
  INBOX: 'INBOX',
  SENT: 'Sent',
  DRAFT: 'Drafts',
  SPAM: 'Spam',
  TRASH: 'Trash',
  ARCHIVE: 'Archive',
};
const UID_VALIDITY = 1;
/** The backfill row that fills the keyword index (row 1 fills search fields). */
const FULL_TEXT_BACKFILL = 2;
/** Threads read from the index per step of a search scan. */
const SEARCH_BATCH = 200;

/** The search fields indexed for a message, from its full header block. */
const searchFields = (fields: Map<string, string[]> | undefined): SearchIndexFields => {
  const addresses = (name: string) => emailAddresses(fields?.get(name)).join(', ');
  return {
    to: addresses('to'),
    cc: addresses('cc'),
    bcc: addresses('bcc'),
    hasAttachment: /^\s*multipart\/mixed/i.test(fields?.get('content-type')?.[0] ?? ''),
  };
};

const fullTextFields = async (raw: Uint8Array, headers: ParsedHeaders, maxChars: number) => {
  const { text, html } = await parseRawMessage(raw);
  const search = searchFields(headers.fields);
  return {
    subject: headers.subject,
    sender: headers.from ?? '',
    recipients: `${search.to}, ${search.cc}`,
    body: (text ?? toText(html ?? '')).slice(0, maxChars),
  };
};

/** The operator a search term uses, for notices: its field, or `text` for plain words. */
const operatorOf = (term: string) => splitSearchTerm(term).field ?? 'text';

const encoder = new TextEncoder();
const crlf = (raw: string) => raw.replace(/\r?\n/g, '\r\n');

/** The header block of a raw message (everything before the first blank line). */
const headerBlock = (raw: Uint8Array) => {
  const text = new TextDecoder('latin1').decode(raw.subarray(0, Math.min(raw.length, 256 * 1024)));
  const end = text.search(/\r?\n\r?\n/);
  return end === -1 ? text : text.slice(0, end);
};

/** A Message-ID made from the content, for mail without one (or reusing another's). */
const contentId = async (raw: Uint8Array) => {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', raw));
  return `${[...digest].map((b) => b.toString(16).padStart(2, '0')).join('')}@cloudflare-mail.invalid`;
};

const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

const isComplete = (deps?: Partial<CloudflareDriverDeps>): deps is CloudflareDriverDeps =>
  !!deps?.blobs && !!deps.transport;
const defaultDeps = async (): Promise<CloudflareDriverDeps> => {
  const [{ env }, { cloudflareEmailTransport }] = await Promise.all([
    import('../../env'),
    import('../cloudflare-mail/transport'),
  ]);
  return {
    blobs: {
      get: async (key) => {
        const object = await env.THREADS_BUCKET.get(key);
        return object ? new Uint8Array(await object.arrayBuffer()) : null;
      },
      put: async (key, value) => {
        await env.THREADS_BUCKET.put(key, value);
      },
      delete: async (key) => {
        await env.THREADS_BUCKET.delete(key);
      },
    },
    transport: cloudflareEmailTransport(env),
  };
};

/** The one of a mailbox's addresses `fromEmail` names; without it, the default one. */
const senderAmong = <T extends { email: string; isDefault: boolean }>(
  own: T[],
  fromEmail?: string | null,
) => {
  const asked = fromEmail && addressOf(fromEmail).toLowerCase();
  return own.find((a) => (asked ? a.email.toLowerCase() === asked : a.isDefault));
};

/** Where a hosted mailbox's raw mail is kept. */
export const hostedRawPrefix = (connectionId: string) => `cloudflare-mail/${connectionId}/`;

export class CloudflareMailManager implements MailManager {
  /** Mail arrives by push (`deliver`); the mailbox never needs a polling alarm. */
  readonly pushOnly = true;
  protected store: ImapIndexStore;
  protected readonly settings: HostedMailboxSettings;
  private depsPromise: Promise<CloudflareDriverDeps>;
  /** Failed passes over the current search-backfill batch. */
  private searchBackfillFailures = 0;
  /** When the last search-backfill pass started (epoch ms). */
  private searchBackfillAt = 0;

  constructor(
    public config: ManagerConfig<HostedMailboxSettings>,
    deps?: Partial<CloudflareDriverDeps>,
  ) {
    if (!config.settings) throw new Error('Hosted mailbox settings are required');
    if (!config.storage) throw new Error('Hosted mailbox driver requires mailbox storage');
    this.store = new ImapIndexStore(config.storage);
    this.store.initialize();
    // Mail filed while the keyword index is off is missing from it: refill when it comes back on.
    if (!config.settings.fullText) this.store.saveSearchBackfill('', false, FULL_TEXT_BACKFILL);
    for (const label of SYSTEM_FOLDER_LABELS)
      if (!this.store.folder(FOLDERS[label])) {
        this.store.upsertFolder({
          path: FOLDERS[label],
          labelId: label,
          system: label,
          delimiter: '/',
          skip: false,
        });
        this.store.updateFolderState(FOLDERS[label], { uidValidity: UID_VALIDITY, uidNext: 1 });
      }
    // A dependency left out falls back to the Cloudflare default (R2 blobs, Email Sending).
    this.depsPromise = isComplete(deps)
      ? Promise.resolve(deps)
      : defaultDeps().then((defaults) => ({ ...defaults, ...deps }));
    this.settings = config.settings;
  }

  private get email() {
    return this.settings.address;
  }

  private async withErrorHandler<T>(
    operation: string,
    fn: () => Promise<T>,
    context?: Record<string, unknown>,
  ): Promise<T> {
    try {
      return await fn();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(`[ERROR] [Cloudflare Driver] Operation: ${operation}`, {
        error: scrub(message),
        context: sanitizeContext(context),
      });
      throw new StandardizedError(
        Object.assign(error instanceof Error ? error : new Error(message), {
          code: error instanceof MailSendError ? error.code : 'CLOUDFLARE_MAIL_ERROR',
        }) as Error & { code: string },
        operation,
        context,
      );
    }
  }

  // ---------------------------------------------------------------- storage

  private rawKey(key: string) {
    return `${hostedRawPrefix(this.settings.connectionId)}${key}.eml`;
  }

  private folderFor(label: string) {
    const upper = label.toUpperCase();
    return (SYSTEM_FOLDER_LABELS as string[]).includes(upper)
      ? FOLDERS[upper as SystemFolderLabel]
      : undefined;
  }

  private nextUid(folder: string) {
    const uid = Math.max(1, this.store.folder(folder)?.uidNext ?? 1);
    this.store.updateFolderState(folder, { uidNext: uid + 1 });
    return uid;
  }

  /** Indexes a raw message into a folder and stores its bytes. Returns its key and thread. */
  private async file(raw: Uint8Array, folder: string, flags: string[], internalDate?: number) {
    const headers = headersFromBlock(headerBlock(raw));
    // Without a Message-ID, key on the content so a redelivery is still recognized.
    headers.messageId ||= await contentId(raw);
    let key = stableId('m', headers.messageId);
    let existing = this.store.message(key);
    const deps = await this.depsPromise;
    // The Message-ID is the sender's choice: other bytes under a stored one are another message,
    // kept apart under its content, never written over the stored one nor filed as it.
    if (existing && !existing.locations.some((location) => location.folder === folder)) {
      const stored = await deps.blobs.get(this.rawKey(key));
      if (stored && !sameBytes(stored, raw)) {
        console.warn('[Cloudflare Driver] Message-ID reused by different mail', { folder });
        headers.messageId = await contentId(raw);
        key = stableId('m', headers.messageId);
        existing = this.store.message(key);
      }
    }
    if (existing?.locations.some((location) => location.folder === folder))
      return { key, threadId: existing.threadId, created: false, category: existing.category };
    // Bytes first: an index row must never point at a missing message.
    if (!existing) await deps.blobs.put(this.rawKey(key), raw);
    const { fullText } = this.settings;
    const result = this.store.upsertMessage({
      folder,
      uidValidity: UID_VALIDITY,
      uid: this.nextUid(folder),
      flags,
      size: raw.length,
      internalDate: internalDate ?? Date.now(),
      headers,
      search: searchFields(headers.fields),
      fullText: fullText && (await fullTextFields(raw, headers, fullText.bodyMaxChars)),
    });
    return result;
  }

  /**
   * Inbound delivery (from Email Routing). Idempotent: Cloudflare may redeliver.
   * Queues the thread for the AI workflow like IMAP live sync does.
   */
  deliver(raw: Uint8Array, labelIds: string[] = []) {
    return this.withErrorHandler('deliver', async () => {
      const keywords = labelIds.map(keywordFromLabelId).filter((k): k is string => !!k);
      const result = await this.file(raw, FOLDERS.INBOX, keywords);
      if (result.created && result.category !== 'promotions')
        this.store.recordNewMail(result.threadId);
      return { threadId: result.threadId, created: result.created };
    });
  }

  protected async rawMessages(messages: StoredMessage[]) {
    const deps = await this.depsPromise;
    const out = new Map<string, Uint8Array>();
    await Promise.all(
      messages.map(async (message) => {
        const raw = await deps.blobs.get(this.rawKey(message.key));
        if (raw) out.set(message.key, raw);
      }),
    );
    return out;
  }

  /** Removes the Sent copy filed under `messageId`, as for a send canceled before it went. */
  protected unfileSent(messageId: string) {
    const id = normalizeMessageId(messageId);
    const locations = (id && this.store.message(stableId('m', id))?.locations) || [];
    return this.removeLocations(
      FOLDERS.SENT,
      locations.filter((location) => location.folder === FOLDERS.SENT).map((l) => l.uid),
    );
  }

  private async removeLocations(folder: string, uids: number[]) {
    const keys = uids
      .map((uid) => this.store.keyAt(folder, uid))
      .filter((key): key is string => !!key);
    this.store.removeLocations(folder, uids);
    const deps = await this.depsPromise;
    // A message stays stored while any folder still holds it.
    await Promise.all(
      keys
        .filter((key) => !this.store.message(key))
        .map((key) =>
          deps.blobs
            .delete(this.rawKey(key))
            .catch((error) =>
              logError('Cloudflare Driver blob delete', error, undefined, { level: 'warn' }),
            ),
        ),
    );
  }

  private move(locations: { folder: string; uid: number }[], destination: string) {
    for (const location of locations) {
      if (location.folder === destination) continue;
      this.store.relocate(location, { folder: destination, uid: this.nextUid(destination) });
    }
  }

  private setFlag(
    locations: { folder: string; uid: number; flags: string[] }[],
    flag: string,
    add: boolean,
  ) {
    for (const location of locations) {
      if (hasFlag(location.flags, flag) === add) continue;
      const flags = add
        ? [...location.flags, flag]
        : location.flags.filter((value) => value.toLowerCase() !== flag.toLowerCase());
      this.store.updateFlags(location.folder, location.uid, flags);
    }
  }

  private threadLocations(threadIds: string[]) {
    return threadIds.flatMap((id) =>
      this.store.threadMessages(id).flatMap((message) => message.locations),
    );
  }

  // ---------------------------------------------------------------- index plumbing (DO)

  /**
   * One pass of the DO's sync loop, which repeats while this is not complete. Hosted mail
   * arrives by push, so the only work is the search-field backfill.
   */
  async syncMailbox() {
    const complete =
      (await this.backfillSearchFields()) &&
      (!this.settings.fullText || (await this.backfillSearchFields(FULL_TEXT_BACKFILL)));
    return { complete, fetched: 0 };
  }

  /**
   * Fills the search fields (to/cc/bcc, has:attachment) of messages indexed before they
   * existed, from the stored header block: one bounded batch per call, resuming from a cursor.
   * Idempotent: rows that have them are skipped, and the cursor only moves after a batch
   * succeeds. A message whose bytes are gone keeps them unknown, and so does one that cannot
   * be read in `limits.attempts` passes: it is skipped (its key logged), never retried
   * forever or reported as a sync error. A call sooner than `limits.intervalMs` after the last
   * pass does nothing, however often the sync loop runs.
   */
  private async backfillSearchFields(backfill = 1) {
    const state = this.store.searchBackfill(backfill);
    if (state.complete) return true;
    const limits = this.settings.searchBackfill;
    const now = Date.now();
    if (now - this.searchBackfillAt < limits.intervalMs) return false;
    this.searchBackfillAt = now;
    const rows = this.store.messageKeysAfter(state.cursor, limits.batch);
    const deps = await this.depsPromise;
    const fullText = backfill === FULL_TEXT_BACKFILL && this.settings.fullText;
    const failed: string[] = [];
    await Promise.all(
      rows
        .filter((row) => row.missing || fullText)
        .map(async ({ key }) => {
          try {
            const raw = await deps.blobs.get(this.rawKey(key));
            if (!raw) return;
            const headers = headersFromBlock(headerBlock(raw));
            if (!fullText) this.store.setSearchFields(key, searchFields(headers.fields));
            else
              this.store.setFullText(
                key,
                await fullTextFields(raw, headers, fullText.bodyMaxChars),
              );
          } catch {
            failed.push(key);
          }
        }),
    );
    if (failed.length) {
      // The next pass re-reads only the rows still missing.
      if (++this.searchBackfillFailures < limits.attempts) return false;
      console.warn('[Cloudflare Driver] search backfill skipped unreadable messages', {
        keys: failed,
      });
    }
    this.searchBackfillFailures = 0;
    const complete = rows.length < limits.batch;
    this.store.saveSearchBackfill(rows.at(-1)?.key ?? state.cursor, complete, backfill);
    return complete;
  }

  pendingThreadChanges(limit: number) {
    return this.store.dirtyThreads(limit);
  }

  acknowledgeThreadChanges(threadIds: string[]) {
    this.store.clearDirty(threadIds);
  }

  takeNewMailThreads() {
    return this.store.takeNewMail();
  }

  async setThreadCategory(threadId: string, category: MailCategory, source: 'ai' | 'user') {
    return this.store.setThreadCategory(threadId, category, source);
  }

  // ---------------------------------------------------------------- reading

  get(threadId: string) {
    return this.withErrorHandler(
      'get',
      async (): Promise<IGetThreadResponse> => {
        const stored = this.store.threadMessages(threadId);
        const raws = await this.rawMessages(stored);
        const labels = new Map<string, string>();
        const messages = [];
        for (const message of stored) {
          const raw = raws.get(message.key);
          if (!raw) continue;
          const { tags, unread, draft } = messageTags(this.store, message);
          for (const tag of tags) labels.set(tag.id, tag.name);
          messages.push(
            toParsedMessage(await parseRawMessage(raw), {
              id: message.key,
              threadId,
              tags,
              unread,
              isDraft: draft,
              internalDate: message.date,
            }),
          );
        }
        return {
          messages,
          latest: messages.findLast((message) => !message.isDraft),
          hasUnread: messages.some((message) => message.unread),
          totalReplies: messages.filter((message) => !message.isDraft).length,
          labels: [...labels].map(([id, name]) => ({ id, name })),
        };
      },
      { threadId },
    );
  }

  recallThreads({ words, threadId, limit }: { words: string[]; threadId?: string; limit: number }) {
    return {
      keyword: this.store.rankedThreads(words, limit),
      graph: threadId ? this.store.relatedThreads(threadId, limit) : [],
    };
  }

  threadBriefs(threadIds: string[]): ThreadBrief[] {
    return threadIds.flatMap((threadId) => {
      const newest = this.store.threadMessages(threadId).at(-1);
      if (!newest) return [];
      const { subject, sender, date, category, threadCategory } = newest;
      return [{ threadId, subject, sender, date, category: threadCategory ?? category }];
    });
  }

  list(params: {
    folder: string;
    query?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string | number;
  }) {
    const { folder, query = '', maxResults = 50, labelIds = [], pageToken } = params;
    return this.withErrorHandler(
      'list',
      async (): Promise<IGetThreadsResponse> => {
        const offset = Number(pageToken) || 0;
        const page = (ids: string[]) => ({
          threads: ids.slice(0, maxResults).map((id) => ({ id, historyId: null })),
          nextPageToken: ids.length > maxResults ? String(offset + maxResults) : null,
        });
        if (query.trim() || labelIds.some(isKeywordLabel))
          return this.search(
            query,
            labelIds,
            maxResults,
            offset,
            query ? await this.ownAddresses() : this.email,
          );
        const path =
          this.folderFor(labelIds[0] ?? '') ??
          this.folderFor({ bin: 'TRASH', draft: 'DRAFT', drafts: 'DRAFT' }[folder] ?? folder);
        if (!path) return { threads: [], nextPageToken: null };
        const rows = this.store.threadsInFolder(path, offset + maxResults + 1);
        return page(rows.slice(offset).map((row) => row.threadId));
      },
      { folder, maxResults, pageToken },
    );
  }

  /**
   * Threads with a message that has every label in `labelIds` and matches `query` (see
   * mail-search-query), newest first: in one SQL query (./hosted-search) when it can express the
   * query, else by scanning the mailbox. Terms are decided from the index
   * only, never from stored messages: labels, dates, subject:, from: and plain words (subject
   * or sender address), and to:/cc:/bcc: addresses and has:attachment. Operators the index
   * cannot answer (unsupported ones, or to:/cc:/bcc:/has:attachment until the search-field
   * backfill is complete) never widen the query: a message they would decide is left out, and
   * the page names them in `ignoredOperators`.
   */
  private search(
    query: string,
    labelIds: string[],
    maxResults: number,
    offset: number,
    ownAddresses: string,
  ) {
    const node = parseSearchQueryLenient(query);
    // Until every message has search fields, answering from some would be partial: ignore them.
    const searchIndexed = this.store.searchBackfill().complete;
    // The database answers what it can express; the scan below covers the rest.
    const where = hostedSearchSql(node, labelIds, {
      ownAddresses,
      indexed: searchIndexed,
      fullText: !!this.settings.fullText && this.store.searchBackfill(FULL_TEXT_BACKFILL).complete,
      now: Date.now(),
    });
    if (where) {
      const ids = this.store.threadsMatching(where, maxResults + 1, offset);
      return {
        threads: ids.slice(0, maxResults).map((id) => ({ id, historyId: null })),
        nextPageToken: ids.length > maxResults ? String(offset + maxResults) : null,
      };
    }
    const ignored = new Set<string>();
    const matches = (message: StoredMessage) => {
      const labels = new Set(messageTags(this.store, message).tags.map((tag) => tag.id));
      if (!labelIds.every((label) => labels.has(label))) return false;
      const byLabel = byLabels(labels, LOCAL_LABEL_TERMS);
      // Sent and Drafts are not sender-indexed; they are this mailbox's own mail.
      const own = message.locations.some(
        (location) => location.folder === FOLDERS.SENT || location.folder === FOLDERS.DRAFT,
      );
      const unknown: string[] = [];
      const verdict = evaluateSearchQuery(node, (term) => {
        const value =
          byLabel(term) ??
          matchSearchTerm(term, {
            date: message.date,
            subject: message.subject,
            from: message.sender ?? (own ? ownAddresses : ''),
            ...(searchIndexed && {
              to: message.to ?? undefined,
              cc: message.cc ?? undefined,
              bcc: message.bcc ?? undefined,
              hasAttachment: message.hasAttachment ?? undefined,
            }),
          });
        if (value === null) unknown.push(term);
        return value;
      });
      // Undecided is not a match: dropping the unknown terms would widen the query.
      if (verdict === null) for (const term of unknown) ignored.add(operatorOf(term));
      return verdict === true;
    };
    const threads: { id: string; historyId: null }[] = [];
    let scanned = offset;
    for (;;) {
      const ids = this.store.threadsByDate(SEARCH_BATCH, scanned);
      for (const id of ids) {
        scanned++;
        for (const message of this.store.threadMessages(id))
          if (matches(message)) {
            threads.push({ id, historyId: null });
            break;
          }
        if (threads.length === maxResults) break;
      }
      if (threads.length === maxResults || ids.length < SEARCH_BATCH) {
        const more =
          threads.length === maxResults && this.store.threadsByDate(1, scanned).length > 0;
        const page = { threads, nextPageToken: more ? String(scanned) : null };
        if (!ignored.size) return page;
        const ignoredOperators = [...ignored];
        // Names only: values can be addresses.
        console.warn('[Cloudflare Driver] search could not apply operators', { ignoredOperators });
        return { ...page, ignoredOperators };
      }
    }
  }

  async count() {
    const names: Record<string, string> = {
      INBOX: 'inbox',
      SENT: 'sent',
      DRAFT: 'drafts',
      SPAM: 'spam',
      TRASH: 'trash',
      ARCHIVE: 'archive',
    };
    const counts = new Map(this.store.folderCounts().map((row) => [row.folder, row]));
    return SYSTEM_FOLDER_LABELS.map((label) => {
      const row = counts.get(FOLDERS[label]);
      const totals = label === 'SENT' || label === 'DRAFT' || label === 'ARCHIVE';
      return {
        labelId: label,
        label: names[label],
        count: (totals ? row?.total : row?.unseen) ?? 0,
      };
    });
  }

  getMessageAttachments(messageId: string, options?: { fresh?: boolean; includeInline?: boolean }) {
    return this.withErrorHandler(
      'getMessageAttachments',
      async () => {
        const message = this.store.message(messageId);
        const raw = message && (await this.rawMessages([message])).get(message.key);
        if (!raw) return [];
        const email = await parseRawMessage(raw);
        return (
          options?.includeInline
            ? email.attachments.map((attachment, index) => ({ attachment, index }))
            : listedAttachments(email)
        )
          .map(({ index }) => attachmentPayload(email, String(index)))
          .filter((attachment): attachment is NonNullable<typeof attachment> => !!attachment);
      },
      { messageId },
    );
  }

  getAttachment(messageId: string, attachmentId: string) {
    return this.withErrorHandler(
      'getAttachment',
      async () => {
        const message = this.store.message(messageId);
        const raw = message && (await this.rawMessages([message])).get(message.key);
        if (!raw) return undefined;
        return attachmentPayload(await parseRawMessage(raw), attachmentId)?.body;
      },
      { messageId, attachmentId },
    );
  }

  // ---------------------------------------------------------------- sending

  automatedSenders() {
    return this.settings.automatedSenders ?? [];
  }

  async sendingStatus() {
    const [status, usage] = await Promise.all([
      this.settings.readStatus(),
      this.settings.sendPool.usage(),
    ]);
    return { active: status === 'active', pending: status === 'pending', ...usage };
  }

  /** Counts `recipients` against the mailbox's pool; throws when a limit would be passed. */
  private async reserveSends(recipients: number, at: Date) {
    const over = await this.settings.sendPool.reserve(recipients, at).catch((error: unknown) => {
      if (error instanceof MailSendError) throw error;
      // The database, before anything was sent.
      throw new MailSendError('Could not count the send', 'E_NOT_STARTED', TRY_AGAIN, [], {
        reason: 'unexpected',
        cause: error,
      });
    });
    if (over === 'day')
      throw new MailSendError('Daily sending limit reached', 'E_DAILY_LIMIT_EXCEEDED', {
        is: 'notSent',
        reason: 'dayLimit',
      });
    if (over === 'month')
      throw new MailSendError('Monthly sending limit reached', 'E_MONTHLY_LIMIT_EXCEEDED', {
        is: 'notSent',
        reason: 'monthLimit',
      });
  }

  private threadingHeaders(data: IOutgoingMessage) {
    const headers = { ...data.headers };
    const has = (name: string) => Object.keys(headers).some((key) => key.toLowerCase() === name);
    if (data.threadId && !data.isForward && !has('in-reply-to')) {
      const ids = this.store
        .threadMessages(data.threadId)
        .map((message) => message.messageId)
        .filter((id): id is string => !!id);
      const last = ids.at(-1);
      if (last) {
        headers['In-Reply-To'] = `<${last}>`;
        if (!has('references')) headers['References'] = ids.map((id) => `<${id}>`).join(' ');
      }
    }
    return headers;
  }

  private messageIdFor(address: string) {
    return `<${crypto.randomUUID()}@${address.split('@')[1]}>`;
  }

  /** Every address the mailbox sends and receives as, the main one first. */
  private async addresses() {
    const extras = (await this.settings.extraAddresses?.()) ?? [];
    const { displayName } = this.settings;
    return [
      { email: this.email, name: displayName, isDefault: !extras.some((e) => e.isDefault) },
      ...extras.map((extra) => ({ ...extra, name: extra.name || displayName })),
    ];
  }

  /** Them as one text, for searches; the main one alone when the others can't be read. */
  private ownAddresses() {
    return this.addresses().then(
      (own) => own.map(({ email }) => email).join(' '),
      (error: unknown) => {
        logError('Cloudflare Driver search addresses', error, undefined, { level: 'warn' });
        return this.email;
      },
    );
  }

  /**
   * The own address to write from when the caller names none: in a thread, the one its last message
   * to the mailbox went to. Undefined leaves it to the default.
   */
  private threadAddress(own: { email: string }[], threadId?: string | null) {
    if (!threadId) return undefined;
    const mine = new Set(own.map(({ email }) => email.toLowerCase()));
    return this.store
      .threadMessages(threadId)
      .reverse()
      .flatMap(({ to, cc }) => emailAddresses([to ?? '', cc ?? '']))
      .find((email) => mine.has(email.toLowerCase()));
  }

  /** The mailbox's addresses, and the one an email goes out from: a draft's own, unless told. */
  private async senderFor(data: IOutgoingMessage, draftId?: string) {
    const own = await this.addresses();
    const asked =
      data.fromEmail ||
      (draftId && this.hasDraft(draftId)
        ? (await this.getDraft(draftId)).fromEmail
        : this.threadAddress(own, data.threadId));
    return { own, sender: senderAmong(own, asked) };
  }

  private async sendRaw(data: IOutgoingMessage, draftId?: string) {
    // Suspension is checked by the send pool, in the transaction that counts the send.
    // Hosted mailboxes send only as themselves, under the name kept here.
    const { own, sender } = await this.senderFor(data, draftId).catch((error: unknown) => {
      throw new MailSendError('Could not read the addresses', 'E_NOT_STARTED', TRY_AGAIN, [], {
        reason: 'unexpected',
        cause: error,
      });
    });
    if (!sender)
      throw new MailSendError(
        'This mailbox does not have that address',
        'E_SENDER_NOT_OWN',
        NOT_SENT,
        [],
        { reason: 'addressNotFound' },
      );
    const from = senderOf(sender.name, sender.email);
    const messageId = this.messageIdFor(sender.email);
    const { raw, recipients } = await buildOutgoingMime(
      { ...data, fromEmail: from, headers: this.threadingHeaders(data) },
      { defaultFrom: from, messageId },
    );
    if (!recipients.length)
      throw new MailSendError('No recipients', 'E_VALIDATION_ERROR', NOT_SENT);
    // Email Routing drops mail sent to its own addresses: self and hosted mailboxes get it here.
    const self = new Set(own.map(({ email }) => email.toLowerCase()));
    const notSelf = recipients.filter((recipient) => !self.has(recipient.toLowerCase()));
    const selfCopies = recipients.length - notSelf.length;
    const toSelf = selfCopies > 0;
    // Self and hosted copies are handed over at once, so a send for later can't include them.
    if (data.scheduledAt && (toSelf || (await this.settings.local?.recipients(notSelf))?.length))
      throw new MailSendError(
        'Scheduled mail can only go to outside addresses',
        'E_VALIDATION_ERROR',
        NOT_SENT,
      );
    const deps = await this.depsPromise;
    const countedAt = new Date();
    await this.reserveSends(recipients.length, countedAt);
    // Before the outside send, so a failure here sends nothing anywhere.
    const local = new Set(
      (notSelf.length &&
        // No refund if this fails: some hosted mailboxes may have the mail already.
        (await this.settings.local?.deliver(notSelf, encoder.encode(crlf(raw))))) ||
        [],
    );
    const others = notSelf.filter((recipient) => !local.has(recipient));
    let delivered: string[] = [];
    let refused = 0;
    try {
      if (others.length)
        ({ messageIds: delivered, refused = 0 } = await deps.transport.send({
          from: sender.email,
          recipients: others,
          raw: crlf(raw),
          scheduledAt: data.scheduledAt,
          countedAt,
        }));
    } catch (error) {
      const fate = fateOf(error);
      // The self copy is filed only after the send, so it never was either.
      await this.settings.sendPool
        .release(unsentOf(fate, others.length) + selfCopies, countedAt)
        .catch((reason) =>
          logError('Cloudflare Driver refund', reason, undefined, { level: 'warn' }),
        );
      if (error instanceof MailSendError && SENDER_PROBLEM_CODES.has(error.code))
        await this.settings.onDeliveryProblem?.(error.code).catch((reason) =>
          logError('Cloudflare Driver delivery problem record', reason, undefined, {
            level: 'warn',
          }),
        );
      const reached = [...(fate.is === 'partly' ? fate.reached : []), ...local];
      if (!reached.length) throw error;
      await this.settings.onSent?.(reached.length, messageId);
      // Some recipients have it: file the Sent copy (no self copy, it was refunded) and say who
      // got it, so a retry doesn't send it to them twice.
      await this.fileSent(raw, error instanceof MailSendError ? error.messageIds : [], false, data);
      throw new MailSendError(
        `Sent to ${reached.length} of ${notSelf.length} recipients, then failed; it is in Sent. Resend only to those missing. ${error instanceof Error ? error.message : ''}`,
        error instanceof MailSendError ? error.code : 'E_DELIVERY_FAILED',
        {
          is: 'partly',
          reached,
          rest:
            (fate.is === 'partly' ? fate.rest : fate.is) === 'maybeSent' ? 'maybeSent' : 'notSent',
        },
      );
    }
    // Refused recipients (e.g. suppressed) were never sent to.
    if (refused)
      await this.settings.sendPool
        .release(refused, countedAt)
        .catch((reason) =>
          logError('Cloudflare Driver refund', reason, undefined, { level: 'warn' }),
        );
    await this.settings.onSent?.(recipients.length - refused, messageId);
    return this.fileSent(raw, delivered, toSelf, data);
  }

  /** Files the sender's copy; failing to file it must not report a send failure. */
  private fileSent(raw: string, delivered: string[], toSelf: boolean, data: IOutgoingMessage) {
    // Recipients see the provider's Message-ID; file our copy under it so replies thread.
    const ids = delivered.map((id) => `<${id.replace(/^<|>$/g, '')}>`);
    const split = raw.search(/\r?\n\r?\n/);
    const filed = ids[0]
      ? raw.slice(0, split).replace(/^Message-ID:.*$/im, `Message-ID: ${ids[0]}`) + raw.slice(split)
      : raw;
    const bytes = encoder.encode(crlf(filed));
    return this.file(bytes, FOLDERS.SENT, ['\\Seen']).then(
      async ({ key, threadId }) => {
        // Read already, as the sender wrote it.
        if (toSelf)
          await this.file(bytes, FOLDERS.INBOX, ['\\Seen']).catch((error) =>
            logError('Cloudflare Driver self copy filing', error, undefined, { level: 'warn' }),
          );
        // Other recipients got other ids: record them as aliases of this message.
        this.store.addReferences(
          key,
          ids.slice(1).map((id) => id.slice(1, -1)),
        );
        return { id: key, threadId };
      },
      (error) => {
        logError('Cloudflare Driver sent copy filing', error, undefined, { level: 'warn' });
        return { id: null, threadId: data.threadId ?? null };
      },
    );
  }

  create(data: IOutgoingMessage) {
    return this.withErrorHandler('create', () => this.sendRaw(data), { data });
  }

  sendDraft(id: string, data: IOutgoingMessage) {
    return this.withErrorHandler(
      'sendDraft',
      async () => {
        const sent = await this.sendRaw(data, id);
        // It went: a draft left behind must not report a failed send.
        await this.deleteDraftLocations(id).catch((error) =>
          logError('Cloudflare Driver sent draft', error, undefined, { level: 'warn' }),
        );
        return sent;
      },
      { id, data },
    );
  }

  // ---------------------------------------------------------------- drafts

  private draftLocations(id: string) {
    return (this.store.message(id)?.locations ?? []).filter(
      (location) => location.folder === FOLDERS.DRAFT,
    );
  }

  /** Drafts being saved this moment, once per save: in between, the store has none of them. */
  private rewriting: string[] = [];

  hasDraft(id: string) {
    return this.rewriting.includes(id) || this.draftLocations(id).length > 0;
  }

  private deleteDraftLocations(id: string) {
    return this.removeLocations(
      FOLDERS.DRAFT,
      this.draftLocations(id).map((location) => location.uid),
    );
  }

  createDraft(data: CreateDraftData) {
    return this.withErrorHandler(
      'createDraft',
      async () => {
        // Only a draft is rewritten in place; any other id starts a new draft.
        const existing =
          data.id && this.draftLocations(data.id).length ? this.store.message(data.id) : null;
        // An address that is gone or can't be read must not lose the draft: sending checks it.
        const own = await this.addresses().catch((error) => {
          logError('Cloudflare Driver draft sender', error, undefined, { level: 'warn' });
          return [];
        });
        const asked = data.fromEmail || this.threadAddress(own, data.threadId);
        const sender = senderAmong(own, asked) ?? {
          name: this.settings.displayName,
          email: this.email,
        };
        const messageId = existing?.messageId
          ? `<${existing.messageId}>`
          : this.messageIdFor(sender.email);
        const raw = encoder.encode(
          crlf(
            await buildDraftMime(data, {
              from: senderOf(sender.name, sender.email),
              messageId,
            }),
          ),
        );
        const key = stableId('m', messageId.slice(1, -1));
        // Same Message-ID, same key: dropping its only location frees the key for the new bytes.
        const old = this.draftLocations(key).map((location) => location.uid);
        this.rewriting.push(key);
        try {
          if (old.length) this.store.removeLocations(FOLDERS.DRAFT, old);
          await this.file(raw, FOLDERS.DRAFT, ['\\Draft', '\\Seen']);
        } finally {
          this.rewriting.splice(this.rewriting.indexOf(key), 1);
        }
        return { id: key, success: true };
      },
      { draftId: data.id },
    );
  }

  getDraft(id: string, options?: { includeInline?: boolean }) {
    return this.withErrorHandler(
      'getDraft',
      async (): Promise<ParsedDraft> => {
        const message = this.store.message(id);
        const raw =
          message && this.draftLocations(id).length
            ? (await this.rawMessages([message])).get(message.key)
            : undefined;
        if (!message || !raw) throw new Error('Draft not found');
        const email = await parseRawMessage(raw);
        const parsed = toParsedMessage(email, {
          id,
          threadId: message.threadId,
          tags: [],
          unread: false,
          isDraft: true,
        });
        const emails = (list: { email: string }[] | null) =>
          (list ?? []).map((address) => address.email).filter(Boolean);
        return {
          id,
          fromEmail: parsed.sender.email,
          threadId: message.threadId,
          inReplyTo: parsed.inReplyTo,
          references: parsed.references,
          to: emails(parsed.to),
          cc: emails(parsed.cc),
          bcc: emails(parsed.bcc),
          subject: email.subject ?? '',
          content: parsed.decodedBody ?? '',
          rawMessage: { internalDate: String(message.date) },
          attachments: (options?.includeInline
            ? email.attachments.map((attachment, index) => ({ attachment, index }))
            : listedAttachments(email)
          )
            .map(({ index }) => attachmentPayload(email, String(index)))
            .filter((attachment): attachment is NonNullable<typeof attachment> => !!attachment),
        };
      },
      { id },
    );
  }

  listDrafts(params: { q?: string; maxResults?: number; pageToken?: string }) {
    const { maxResults = 20, pageToken } = params;
    return this.withErrorHandler(
      'listDrafts',
      async () => {
        const offset = Number(pageToken) || 0;
        const rows = this.store.threadsInFolder(FOLDERS.DRAFT, offset + maxResults + 1);
        const messages = rows
          .slice(offset, offset + maxResults)
          .flatMap((row) =>
            this.store
              .threadMessages(row.threadId)
              .filter((message) => message.locations.some((l) => l.folder === FOLDERS.DRAFT)),
          );
        const raws = await this.rawMessages(messages);
        const threads = [];
        for (const message of messages) {
          const raw = raws.get(message.key);
          if (!raw) continue;
          const parsed = toParsedMessage(await parseRawMessage(raw), {
            id: message.key,
            threadId: message.threadId,
            ...messageTags(this.store, message),
            isDraft: true,
          });
          threads.push({
            id: message.key,
            historyId: message.threadId,
            $raw: { ...parsed, decodedBody: undefined, attachments: undefined },
          });
        }
        return {
          threads,
          nextPageToken: rows.length > offset + maxResults ? String(offset + maxResults) : null,
        };
      },
      { maxResults, pageToken },
    );
  }

  async listThreadDrafts(threadId: string) {
    return this.store
      .threadMessages(threadId)
      .filter((message) => message.locations.some((l) => l.folder === FOLDERS.DRAFT))
      .map((message) => ({ draftId: message.key, messageId: message.key }));
  }

  deleteDraft(id: string) {
    return this.withErrorHandler('deleteDraft', () => this.deleteDraftLocations(id), { id });
  }

  // ---------------------------------------------------------------- mutations

  private applyKeywords(threadIds: string[], addLabels: string[], removeLabels: string[]) {
    for (const [labels, add] of [
      [addLabels, true],
      [removeLabels, false],
    ] as const)
      for (const label of labels) {
        const keyword = keywordFromLabelId(label);
        if (!keyword) continue;
        const targets = this.threadLocations(threadIds).filter(
          (location) => location.folder !== FOLDERS.DRAFT,
        );
        this.setFlag(targets, keyword, add);
      }
  }

  async applyTagLabels(threadIds: string[], addLabels: string[], removeLabels: string[]) {
    this.applyKeywords(threadIds, addLabels, removeLabels);
    return { unsupported: addLabels.filter((label) => !isKeywordLabel(label)) };
  }

  modifyLabels(threadIds: string[], options: { addLabels: string[]; removeLabels: string[] }) {
    return this.withErrorHandler(
      'modifyLabels',
      async () => {
        const { addLabels, removeLabels } = options;
        const flagOps: [string, string][] = [
          ['UNREAD', '\\Seen'],
          ['STARRED', '\\Flagged'],
          ['IMPORTANT', '$Important'],
        ];
        for (const [label, flag] of flagOps) {
          const add = addLabels.includes(label);
          if (!add && !removeLabels.includes(label)) continue;
          // UNREAD is the inverse of \Seen.
          this.setFlag(this.threadLocations(threadIds), flag, label === 'UNREAD' ? !add : add);
        }
        this.applyKeywords(threadIds, addLabels, removeLabels);

        const folderLabels: readonly SystemFolderLabel[] = ['INBOX', 'SPAM', 'TRASH', 'ARCHIVE'];
        const isFolderLabel = (l: string): l is SystemFolderLabel =>
          folderLabels.some((f) => f === l);
        const addFolder = addLabels.map((l) => l.toUpperCase()).find(isFolderLabel);
        const removed = new Set<string>(
          removeLabels.map((l) => l.toUpperCase()).filter(isFolderLabel),
        );
        if (!addFolder && !removed.size) return;
        const labelOf = (folder: string) => this.store.folder(folder)?.labelId ?? folder;
        const current = threadIds.flatMap((id) =>
          this.store
            .threadMessages(id)
            .flatMap((message) => message.locations.map((l) => ({ ...l, sent: message.sent }))),
        );
        const inSent = (l: { folder: string }) => labelOf(l.folder) === 'SENT';
        let destination: string;
        let sources: typeof current;
        if (addFolder) {
          destination = FOLDERS[addFolder];
          // Trashing/reporting a conversation takes all of it wherever it is (the app always
          // sends it with INBOX removed, even for archived or snoozed mail), except drafts and your
          // own replies, which stay in Sent unless the whole thread is mail you sent.
          if (addFolder === 'TRASH' || addFolder === 'SPAM') {
            const movable = current.filter(
              (l) => !['DRAFT', addFolder].includes(labelOf(l.folder)),
            );
            const sentOnly = current.every(
              (l) => inSent(l) || labelOf(l.folder) === 'DRAFT' || l.sent,
            );
            sources = sentOnly ? movable : movable.filter((l) => !inSent(l));
          } else if (removed.size) sources = current.filter((l) => removed.has(labelOf(l.folder)));
          // Back to the inbox (unarchive, a snooze waking) takes the archived copies.
          else if (addFolder === 'INBOX')
            sources = current.filter((l) => labelOf(l.folder) === 'ARCHIVE');
          else sources = current.filter((l) => labelOf(l.folder) === 'INBOX');
        } else {
          // Archive = leave INBOX; un-spam / restore = back to INBOX.
          destination = FOLDERS[removed.has('SPAM') || removed.has('TRASH') ? 'INBOX' : 'ARCHIVE'];
          sources = current.filter((l) => removed.has(labelOf(l.folder)));
        }
        // Restoring from Bin or Spam takes mail you sent back to Sent, not the Inbox.
        if (destination === FOLDERS.INBOX && (removed.has('TRASH') || removed.has('SPAM'))) {
          this.move(
            sources.filter((l) => l.sent),
            FOLDERS.SENT,
          );
          sources = sources.filter((l) => !l.sent);
        }
        this.move(sources, destination);
      },
      { threadIds, options },
    );
  }

  markAsRead(threadIds: string[]) {
    return this.modifyLabels(threadIds, { addLabels: [], removeLabels: ['UNREAD'] });
  }

  markAsUnread(threadIds: string[]) {
    return this.modifyLabels(threadIds, { addLabels: ['UNREAD'], removeLabels: [] });
  }

  normalizeIds(ids: string[]) {
    return { threadIds: ids.map((id) => (id.startsWith('thread:') ? id.substring(7) : id)) };
  }

  /** Permanently deletes a thread (or a single message, by key). */
  delete(id: string) {
    return this.withErrorHandler(
      'delete',
      async () => {
        const messages = this.store.threadMessages(id);
        const targets = messages.length
          ? messages
          : [this.store.message(id)].filter((m): m is StoredMessage => !!m);
        const byFolder = new Map<string, number[]>();
        for (const location of targets.flatMap((message) => message.locations))
          byFolder.set(location.folder, [...(byFolder.get(location.folder) ?? []), location.uid]);
        for (const [folder, uids] of byFolder) await this.removeLocations(folder, uids);
      },
      { id },
    );
  }

  deleteAllSpam() {
    return this.withErrorHandler('deleteAllSpam', async (): Promise<DeleteAllSpamResponse> => {
      const uids = this.store.knownUids(FOLDERS.SPAM);
      await this.removeLocations(FOLDERS.SPAM, uids);
      return { success: true, message: `Deleted ${uids.length} spam messages`, count: uids.length };
    });
  }

  // ---------------------------------------------------------------- labels (tags)

  async getUserLabels(): Promise<Label[]> {
    return this.store.keywordLabels().map((label) => ({
      id: keywordLabelId(label.keyword),
      name: label.name,
      type: 'user',
    }));
  }

  async getLabel(id: string): Promise<Label> {
    const keyword = keywordFromLabelId(id);
    const tag = keyword ? this.store.keywordLabel(keyword) : undefined;
    if (tag) return { id, name: tag.name, type: 'user' };
    if (this.folderFor(id)) return { id: id.toUpperCase(), name: id.toUpperCase(), type: 'system' };
    throw new Error(`Label ${id} not found`);
  }

  /** Every user label is a tag: hosted mailboxes have no user folders. */
  async createLabel(label: { name: string }) {
    if (this.store.keywordByName(label.name)) return;
    const keyword = keywordForName(label.name, (candidate) => !!this.store.keywordLabel(candidate));
    this.store.registerKeyword(keyword, label.name, 'app');
  }

  async updateLabel(id: string, label: { name: string }) {
    const keyword = keywordFromLabelId(id);
    if (!keyword || !this.store.keywordLabel(keyword)) throw new Error(`Label ${id} not found`);
    this.store.renameKeyword(keyword, label.name);
  }

  async deleteLabel(id: string) {
    const keyword = keywordFromLabelId(id);
    if (!keyword) throw new Error('Only user labels can be deleted');
    for (const location of this.store.keywordLocations(keyword))
      this.store.updateFlags(
        location.folder,
        location.uid,
        location.flags.filter((flag) => flag.toLowerCase() !== keyword.toLowerCase()),
      );
    this.store.forgetKeyword(keyword);
  }

  // ---------------------------------------------------------------- account

  async getUserInfo() {
    return { address: this.email, name: this.settings.displayName ?? '', photo: '' };
  }

  setSenderName(name: string) {
    this.settings.displayName = name;
  }

  async getEmailAliases() {
    return (await this.addresses()).map(({ email, name, isDefault }) => ({
      email,
      name: name ?? undefined,
      primary: email === this.email,
      isDefault,
    }));
  }

  getScope() {
    return 'cloudflare';
  }

  async getTokens() {
    return { tokens: {} };
  }

  async listHistory<T>(): Promise<{ history: T[]; historyId: string }> {
    return { history: [], historyId: '' };
  }

  async revokeToken() {
    return true;
  }
}
