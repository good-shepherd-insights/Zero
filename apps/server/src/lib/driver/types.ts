import type { IOutgoingMessage, ParsedMessage, Label, DeleteAllSpamResponse } from '../../types';
import { ThreadListSummarySchema, type ThreadListSummary } from '../thread-list-summary';
import type { RateLimitScope } from '../mail-providers/types';
import type { EncryptedSecret } from '../crypto/credentials';
import type { OutboxReason, OutboxState } from '../outbox';
import type { LabelStorage } from '../mail-label-store';
import { ParsedMessageSchema } from '../../types';
import type { CreateDraftData } from '../schemas';
import type { SendUsage } from '../usage';
import { z } from 'zod';

export interface IGetThreadResponse {
  providerHistoryId?: string;
  messages: ParsedMessage[];
  latest?: ParsedMessage;
  hasUnread: boolean;
  totalReplies: number;
  labels: { id: string; name: string }[];
  isLatestDraft?: boolean;
  importing?: boolean;
  importBlocked?: boolean;
}

export const IGetThreadResponseSchema = z.object({
  messages: z.array(ParsedMessageSchema),
  latest: ParsedMessageSchema.optional(),
  hasUnread: z.boolean(),
  totalReplies: z.number(),
  labels: z.array(z.object({ id: z.string(), name: z.string() })),
  /** Not stored yet: an import has started, and the thread is pushed to the app when it lands. */
  importing: z.boolean().optional(),
  /** That import stopped: it starts again only through mail.retryMailboxSync. */
  importBlocked: z.boolean().optional(),
});

export interface ParsedDraft {
  id: string;
  fromEmail?: string;
  threadId?: string;
  inReplyTo?: string;
  references?: string;
  to?: string[];
  subject?: string;
  content?: string;
  rawMessage?: {
    internalDate?: string | null;
  };
  cc?: string[];
  bcc?: string[];
  attachments?: {
    filename: string;
    mimeType: string;
    size: number;
    body: string;
    headers?: { name: string; value: string }[];
  }[];
}

export interface IConfig {
  auth?: {
    access_token: string;
    refresh_token: string;
    email: string;
  };
}

export interface ImapServerSettings {
  host: string;
  port: number;
  security: 'tls' | 'starttls';
  username: string;
}

/** Connection settings for `providerId = 'imap'` (see mail0_connection_imap). */
export interface ImapManagerSettings {
  connectionId: string;
  displayName?: string | null;
  imap: ImapServerSettings;
  smtp: ImapServerSettings;
  authMethod: 'password' | 'xoauth2';
  oauthProvider?: 'google' | 'microsoft' | null;
  /** Encrypted password (password auth) or refresh token (XOAUTH2). AAD = connectionId. */
  secret: EncryptedSecret;
  /** XOAUTH2 access token cached on the connection row, if still valid. */
  accessToken?: string | null;
  serverSavesSent: boolean;
  /** Called when an OAuth provider rotates the refresh token, so it can be persisted. */
  onSecretRotated?: (secret: EncryptedSecret) => Promise<void>;
  /** Called when the server refuses the login, so the mailbox asks for a reconnect. */
  onRefused?: () => Promise<void>;
}

/** `S` is the provider's own per-connection settings (see lib/mail-providers). */
export type ManagerConfig<S = unknown> = {
  auth: {
    userId: string;
    // accountId: string;
    accessToken: string;
    refreshToken: string;
    email: string;
    /** Names the mailbox in the log; none while it is being connected. */
    connectionId?: string;
  };
  settings?: S;
  /** Durable per-mailbox storage (the ZeroDriver DO's SQLite) for providers that need an index. */
  storage?: LabelStorage;
};

export type ThreadBrief = {
  threadId: string;
  subject: string;
  sender: string | null;
  date: number;
  category: 'personal' | 'promotions' | 'updates' | null;
};

export interface MailManager {
  config: ManagerConfig;
  getMessageAttachments(
    id: string,
    options?: { fresh?: boolean; includeInline?: boolean },
  ): Promise<
    {
      filename: string;
      mimeType: string;
      size: number;
      attachmentId: string;
      headers: { name: string; value: string }[];
      body: string;
    }[]
  >;
  get(id: string): Promise<IGetThreadResponse>;
  create(data: IOutgoingMessage): Promise<{ id?: string | null; threadId?: string | null }>;
  /** Like `create`, from a saved draft, which it removes. */
  sendDraft(id: string, data: IOutgoingMessage): Promise<{ threadId?: string | null } | void>;
  /**
   * Before an email goes to these people one by one with `create`: throws a MailSendError when it
   * can't go to all of them, so that a limit reached on the way doesn't stop it halfway.
   */
  checkCopies?(recipients: string[], scheduledAt?: string): Promise<void>;
  createDraft(
    data: CreateDraftData,
  ): Promise<{ id?: string | null; success?: boolean; error?: string }>;
  getDraft(id: string, options?: { includeInline?: boolean }): Promise<ParsedDraft>;
  deleteDraft(id: string): Promise<void>;
  /** Drafts that belong to a thread, mapping provider draft id -> the draft's message id. */
  /**
   * Drivers whose `sendDraft` would send a draft deleted elsewhere: whether it is there, or null when
   * not seeing it proves nothing (the mail lives on a server this copy may be behind).
   */
  hasDraft?(id: string): boolean | null;
  listThreadDrafts(threadId: string): Promise<{ draftId: string; messageId: string }[]>;
  listDrafts(params: { q?: string; maxResults?: number; pageToken?: string }): Promise<{
    threads: { id: string; historyId: string | null; $raw: unknown }[];
    nextPageToken: string | null;
  }>;
  delete(id: string): Promise<void>;
  list(params: {
    folder: string;
    query?: string;
    maxResults?: number;
    labelIds?: string[];
    pageToken?: string | number;
  }): Promise<IGetThreadsResponse>;
  count(): Promise<{ count?: number; label?: string; labelId?: string }[]>;
  /** Providers that meter sending report it here; others leave it out. */
  /** Threads for AI recall: by keyword over `words`, and related to `threadId` by sender. */
  recallThreads?(input: { words: string[]; threadId?: string; limit: number }): {
    keyword: string[];
    graph: string[];
  };
  /** Drivers that write the From name themselves: the open mailbox sends with `name` from now on. */
  setSenderName?(name: string): void;
  /** Each thread's newest message, in brief, in the order given; unknown ids are left out. */
  threadBriefs?(threadIds: string[]): ThreadBrief[];
  /** The date the mailbox stores for each of a thread's messages, drafts left out, by message id. */
  messageDates?(threadId: string): Map<string, number>;
  sendingStatus?(): Promise<SendingStatus>;
  /** Addresses the provider files mail from itself (e.g. a welcome), which waits on no reply. */
  automatedSenders?(): string[];
  /** Outreach sending, implemented by providers that declare `capabilities.sending`. */
  sending?: OutreachSending;
  getTokens(
    code: string,
  ): Promise<{ tokens: { access_token?: string; refresh_token?: string; expiry_date?: number } }>;
  getUserInfo(
    tokens?: ManagerConfig['auth'],
  ): Promise<{ address: string; name: string; photo: string }>;
  getScope(): string;
  listHistory<T>(historyId: string): Promise<{ history: T[]; historyId: string }>;
  getMailboxHistoryId?(): Promise<string>;
  listMailboxThreadIds?(
    pageToken?: string,
  ): Promise<{ ids: string[]; nextPageToken: string | null }>;
  watchMailbox?(topicName: string): Promise<{ expiration: number }>;
  /**
   * Pull-based providers (IMAP): runs one bounded sync pass into the provider's local index.
   * `complete` is false while more work (backfill, a large batch of new mail) remains.
   */
  syncMailbox?(options?: {
    refreshFolders?: boolean;
  }): Promise<{ complete: boolean; fetched: number }>;
  /** How long syncMailbox still does nothing, because the provider asked for no more calls. */
  readonly syncPauseMs?: number;
  /** Threads changed by syncMailbox (or local mutations) that the mailbox must re-import. */
  pendingThreadChanges?(limit: number): string[];
  acknowledgeThreadChanges?(threadIds: string[]): void;
  /**
   * Pull-based providers (IMAP): returns and clears the threads that received new incoming
   * mail since the last call (excluding backfill, sent mail and drafts), for the AI workflow.
   */
  takeNewMailThreads?(): string[];
  /**
   * Providers without native inbox categories (IMAP): overrides the header-derived
   * category (Personal / Promotions / Updates) of a thread. Returns whether it changed.
   */
  setThreadCategory?(
    threadId: string,
    category: 'personal' | 'promotions' | 'updates',
    source: 'ai' | 'user',
  ): Promise<boolean>;
  /** Mail arrives only by push (`deliver`), so the mailbox needs no polling alarm. */
  readonly pushOnly?: boolean;
  /** Push-delivered providers: files one inbound raw RFC 5322 message. Idempotent. */
  /** `labelIds`: tag labels the message arrives with (filed already tagged, so the import sees them). */
  deliver?(raw: Uint8Array, labelIds?: string[]): Promise<{ threadId: string; created: boolean }>;
  /** Releases open protocol connections. */
  dispose?(): Promise<void>;
  /**
   * Push for pull-based providers (IMAP IDLE): resolves when the inbox changes, after
   * `maxMs`, or when `signal` aborts. `unsupported` means the server can't push.
   */
  waitForInboxChange?(options: {
    maxMs: number;
    signal?: AbortSignal;
  }): Promise<'changed' | 'timeout' | 'aborted' | 'unsupported'>;
  /** Closes the push connection opened by waitForInboxChange. */
  stopWatching?(): Promise<void>;
  markAsRead(threadIds: string[]): Promise<void>;
  markAsUnread(threadIds: string[]): Promise<void>;
  batchModifyMessageLabels?(
    messageIds: string[],
    addLabelIds: string[],
    removeLabelIds: string[],
  ): Promise<void>;
  normalizeIds(id: string[]): { threadIds: string[] };
  modifyLabels(
    id: string[],
    options: { addLabels: string[]; removeLabels: string[] },
  ): Promise<void>;
  getAttachment(messageId: string, attachmentId: string): Promise<string | undefined>;
  getUserLabels(): Promise<Label[]>;
  getLabel(id: string): Promise<Label>;
  createLabel(
    label: {
      name: string;
      color?: { backgroundColor: string; textColor: string };
    },
    options?: {
      /**
       * `tag` asks for a label that tags messages without moving them. Only IMAP
       * distinguishes the two (keyword vs folder); Gmail and Outlook ignore it.
       */
      kind?: 'tag' | 'folder';
    },
  ): Promise<void>;
  /**
   * Providers with non-moving tag labels (IMAP keywords): adds/removes tag labels on
   * threads. Returns the added labels the server could not store, which the caller
   * keeps app-side instead.
   */
  applyTagLabels?(
    threadIds: string[],
    addLabels: string[],
    removeLabels: string[],
  ): Promise<{ unsupported: string[] }>;
  updateLabel(
    id: string,
    label: { name: string; color?: { backgroundColor: string; textColor: string } },
  ): Promise<LabelRefusal | void>;
  deleteLabel(id: string): Promise<LabelRefusal | void>;
  /** Providers with `recentOnly`: what a list of this folder leaves out. */
  folderState?(folder: string): Promise<FolderState>;
  /** `isDefault`: new mail goes out from it, where the mailbox itself keeps that choice. */
  getEmailAliases(): Promise<
    { email: string; name?: string; primary?: boolean; isDefault?: boolean }[]
  >;
  revokeToken(token: string): Promise<boolean>;
  deleteAllSpam(): Promise<DeleteAllSpamResponse>;
}

/** Why a label was not changed. A value: an error loses its reason on the way (Workers RPC). */
export interface LabelRefusal {
  refused: 'labelOnTooMany';
  params: { name: string; max: number };
}

/** What the provider's folder has that the app's doesn't. */
export interface FolderState {
  /** Mail older than the app keeps; a search finds it. */
  older?: boolean;
  /** Newer mail: the folder could not be read since then (ISO time), longer than a short fault. */
  stuckSince?: string;
}

export interface IGetThreadsResponse extends FolderState {
  threads: {
    id: string;
    historyId: string | null;
    $raw?: unknown;
    summary?: ThreadListSummary | null;
  }[];
  nextPageToken: string | null;
  /** Search operators the provider could not apply; threads they would decide are left out. */
  ignoredOperators?: string[];
  /** The provider stopped looking at its limit: older mail may match too. */
  incomplete?: boolean;
}

export const IGetThreadsResponseSchema = z.object({
  threads: z.array(
    z.object({
      id: z.string(),
      historyId: z.string().nullable(),
      $raw: z.unknown().optional(),
      /** Row data for the mail list; null when the thread isn't available locally yet. */
      summary: ThreadListSummarySchema.nullable().optional(),
    }),
  ),
  nextPageToken: z.string().nullable(),
  ignoredOperators: z.array(z.string()).optional(),
  incomplete: z.boolean().optional(),
  older: z.boolean().optional(),
  stuckSince: z.string().optional(),
});

export interface SendingStatus extends SendUsage {
  active: boolean;
  /** Opened before its domain is live: nothing sends or arrives yet. */
  pending?: boolean;
  /** Sending is suspended; the delivery problems, in how many days, that do that. */
  paused?: { problems: number; days: number };
  /** Today's limit is reached and mail waits for it: when it can go again (ISO time). */
  resumesAt?: string;
}

/** A send held back by sending hours or a pace limit: the Waiting to send folder. */
export interface HeldSend {
  id: string;
  to: string[];
  subject: string;
  queuedAt: string;
  /** What holds it (`day`: today's limit); null when that was not recorded. */
  heldBy: { kind: 'hours' | 'limit'; ruleId: string } | { kind: 'day' } | null;
  /** The provider's projection from the current queue, not a promise. */
  estimatedSendAt: string | null;
  /** Some people have it already: `to` is who doesn't. */
  partly?: boolean;
}

/** What became of a held send the person sent now. */
export type SentNow = { id: string } & (
  | { is: 'sent' }
  /** Until `at`; null when that is not known. */
  | { is: 'waiting'; at: string | null }
  | { is: 'notSent'; reason: OutboxReason | 'heldEmailNotFound' | null }
);

/** A send set for a later time: the Scheduled folder. */
export interface ScheduledSend {
  id: string;
  to: string[];
  subject: string;
  scheduledAt: string;
  /** Mail the app itself holds (lib/outbox): where it is, and why it was not sent. */
  state?: OutboxState;
  reason?: OutboxReason | null;
}

export interface SendingWindow {
  /** 0 is Monday, 6 is Sunday. */
  days: number[];
  /** Minutes past local midnight. */
  startMinute: number;
  endMinute: number;
}

/**
 * A Settings › Sending rule: weekly sending hours, or a pace limit. `reach` is the whole
 * business's mail (owners and admins change it) or this mailbox's alone.
 */
export type SendingRule =
  | {
      id: string;
      kind: 'hours';
      reach: 'business' | 'mailbox';
      /** Off, it is kept but holds nothing. */
      enabled: boolean;
      timezone: string;
      windows: SendingWindow[];
      /** Opening and closing drift by up to this many minutes either way. */
      jitterMinutes: number;
    }
  | {
      id: string;
      kind: 'limit';
      reach: 'business' | 'mailbox';
      scope: RateLimitScope;
      amount: number;
      perSeconds: number;
    };

/**
 * A rule to create (no id) or replace (its id). Its reach follows from its kind and scope; hours
 * stay on or off, and new ones are on.
 */
export type SendingRuleInput =
  | (Omit<Extract<SendingRule, { kind: 'hours' }>, 'id' | 'reach' | 'enabled'> & { id?: string })
  | (Omit<Extract<SendingRule, { kind: 'limit' }>, 'id' | 'reach'> & { id?: string });

export interface OptOut {
  address: string;
  reason: 'complaint' | 'bounce' | 'unsubscribe' | 'manual';
  createdAt: string;
}

/** An attachment turned into readable text. */
export interface AttachmentText {
  status: 'ready' | 'partial' | 'unsupported' | 'failed';
  pages: number | null;
  text: string | null;
}

/**
 * What the Sending folders, composer and Settings › Sending call. Every method acts on this
 * mailbox's own mail and rules only.
 */
export interface OutreachSending {
  held(): Promise<HeldSend[]>;
  /** Sends held mail now; says what became of each. */
  sendNow(ids: string[]): Promise<SentNow[]>;
  scheduled(): Promise<ScheduledSend[]>;
  reschedule(id: string, at: string): Promise<void>;
  cancel(id: string): Promise<void>;
  rules(): Promise<SendingRule[]>;
  /** `managesBusiness`: the member is an owner or admin, so may change business-wide rules. */
  saveRule(rule: SendingRuleInput, managesBusiness: boolean): Promise<void>;
  /** Switches hours on or off and changes nothing else of them. */
  switchHours(id: string, enabled: boolean, managesBusiness: boolean): Promise<void>;
  deleteRule(id: string, managesBusiness: boolean): Promise<void>;
  attachmentText(messageId: string, attachmentId: string): Promise<AttachmentText | null>;
}

/** OutreachSending's methods by name, so one can be called by name with its own arguments. */
export type OutreachMethods = {
  [K in keyof OutreachSending]: (
    ...args: Parameters<OutreachSending[K]>
  ) => ReturnType<OutreachSending[K]>;
};

/** Sends one built RFC 5322 message. Pluggable so paid tenants can use their own account. */
export interface MailTransport {
  /**
   * Returns the Message-IDs the provider gave the delivered message (it may replace ours), and
   * how many recipients it `refused` without sending (e.g. suppressed), if any.
   */
  send(input: {
    from: string;
    recipients: string[];
    raw: string;
    /** Only for a transport whose provider declares `capabilities.sending.schedule`. */
    scheduledAt?: string;
    /** When the send was counted against the pool: a later refund must name the same time. */
    countedAt?: Date;
    idempotencyKey?: string;
  }): Promise<{ messageIds: string[]; refused?: number }>;
}

/**
 * Why an email certainly did not go. `draftGone`: its draft was sent or deleted elsewhere;
 * `addressNotFound`: the mailbox no longer has the address it was to go out from;
 * `noPostalAddress`: marketing email needs one; `optedOut`: everyone it is for opted out;
 * `waitedTooLong`: its sending hours or limits left it no time to go; `emailTooLarge`: its provider
 * takes no email this large.
 */
export type NotSentReason =
  | 'dayLimit'
  | 'monthLimit'
  | 'reconnect'
  | 'refused'
  | 'draftGone'
  | 'addressNotFound'
  | 'noPostalAddress'
  | 'optedOut'
  | 'waitedTooLong'
  | 'emailTooLarge';

/** What a failed send did with the email. */
export type SendFate =
  /** Nobody got it, and trying again won't help by itself. */
  | { is: 'notSent'; reason?: NotSentReason }
  /** Nobody got it; it can be tried again, no sooner than `at` (epoch ms). */
  | { is: 'retryAt'; at: number }
  /** `reached` have it; the others get it from `at` on (epoch ms), when its rules let it go. */
  | { is: 'waiting'; at: number; heldBy: HeldSend['heldBy']; reached: string[] }
  /** Some recipients got it; `rest` is what became of the others. */
  | { is: 'partly'; reached: string[]; rest: 'notSent' | 'maybeSent' }
  /** The answer was lost: any of them may have it. */
  | { is: 'maybeSent' };

/**
 * A mailbox's answer for an email that reached nobody: why, and what the other side said where the
 * driver means it for people. A value, because an error loses its reason on the way to another Worker.
 */
export type SendRefusal = {
  notSent:
    | Exclude<NotSentReason, 'reconnect' | 'refused'>
    | 'connectionExpired'
    | 'domainNotLive'
    | 'heldEmailNotFound'
    | 'mailboxNotFound'
    | 'notThisMailbox'
    | 'outboxTooLarge'
    | 'ownersAndAdminsOnly'
    | 'pacingRulesFull'
    | 'providerRefused'
    | 'rateLimited'
    | 'ruleUnsupported'
    | 'scheduleOutsideOnly'
    | 'sendingPaused'
    | 'signaturesUnavailable'
    | 'signingFailed'
    | 'unexpected';
  detail?: string;
};

export const NOT_SENT: SendFate = { is: 'notSent' };
export const TRY_AGAIN: SendFate = { is: 'retryAt', at: 0 };

/**
 * A failed send, with the provider's code (e.g. `E_RECIPIENT_SUPPRESSED`) and what it did with the
 * email. Every driver's `create` and `sendDraft` fail with one, wrapped or not; the driver judges
 * its own provider's errors, and says `maybeSent` when it can't tell.
 */
export class MailSendError extends Error {
  constructor(
    message: string,
    public code: string,
    public fate: SendFate = { is: 'maybeSent' },
    /** Message-IDs the provider gave the recipients it did reach. */
    public messageIds: string[] = [],
    /**
     * `reason`: what the app says about it, when `fate` alone doesn't tell. `detail`: words shown
     * after a plain refusal; `message` itself is only logged.
     */
    private options: ErrorOptions & { reason?: SendRefusal['notSent']; detail?: string } = {},
  ) {
    super(message, options);
  }

  /** The HTTP status the provider answered with, where the driver sets it. */
  status?: number;

  /** What the app says about an email that reached nobody; null when somebody may have it. */
  get refusal(): SendRefusal | null {
    const { fate } = this;
    if (fate.is !== 'notSent' && fate.is !== 'retryAt') return null;
    const { reason, detail } = this.options;
    if (reason) return { notSent: reason };
    if (fate.is === 'retryAt') return { notSent: 'rateLimited' };
    if (fate.reason === 'reconnect') return { notSent: 'connectionExpired' };
    if (fate.reason && fate.reason !== 'refused') return { notSent: fate.reason };
    return { notSent: 'providerRefused', detail };
  }
}

/**
 * An outreach call's answer: its result, or the refusal the app explains, with the provider's own
 * words for the log. A value, like SendRefusal, because an error loses its fields over RPC.
 */
export type OutreachAnswer<T> = { done: T } | { refused: SendRefusal['notSent']; message: string };

/** A provider's refusal of an outreach call, when it certainly did nothing; null otherwise. */
export const outreachRefusal = (error: unknown) => {
  const refusal = error instanceof MailSendError && error.refusal;
  return refusal ? { refused: refusal.notSent, message: error.message } : null;
};
