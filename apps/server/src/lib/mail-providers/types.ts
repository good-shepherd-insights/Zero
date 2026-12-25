/**
 * The contract every mail provider implements. A provider is one module exporting a
 * `MailProvider`, listed once in ./index.ts; nothing else in the app names it.
 */
import type { ConnectLive, ConnectRun } from '../cloudflare-mail/connect-webhook';
import type { MailManager, ManagerConfig, OptOut } from '../driver/types';
import { authProviders, isProviderEnabled } from '../auth-providers';
import type { ConnectRecord } from '../cloudflare-mail/domains';
import type { LabelStorage } from '../mail-label-store';
import { openToken } from '../crypto/stored-tokens';
import type { connection } from '../../db/schema';
import type { AnyTRPCRouter } from '@trpc/server';
import type { MailProviderId } from './ids';
import type { ZeroEnv } from '../../env';
import type { DB } from '../../db';

export type Connection = typeof connection.$inferSelect;

/** What the app does differently per provider. The client receives these too. */
export interface ProviderCapabilities {
  /** The query syntax the AI search assistant writes. */
  searchSyntax: 'gmail' | 'imap';
  /** Inbox categories: the provider's own, assigned by Zero from headers and AI, or none. */
  categories: 'native' | 'assigned' | 'none';
  /** The daily job wakes the mailbox to repair its sync. */
  scheduledRecovery: boolean;
  /** The daily job renews its push subscription (see lib/factories). */
  pushSubscription: boolean;
  /** A reply drafted from another mailbox's message keeps its threading. */
  crossMailboxReplies: boolean;
  /** How the app names, creates, colours and opens labels; `color` when a chosen colour is saved. */
  labels: {
    noun: 'labels' | 'folders';
    create: boolean;
    color: boolean;
    open: 'filter' | 'route';
  };
  /**
   * The app keeps only its recent mail; `app` is where the person finds the rest. Its driver says
   * what a folder leaves out (`folderState`).
   */
  recentOnly?: { app: string };
  /**
   * How the connect screen adds a mailbox: OAuth sign-in, the IMAP/SMTP server form, a hosted
   * address, a sign-in the provider hosts for an account that needs a paid plan, or not there
   * (e.g. made in another step).
   */
  connect: 'oauth' | 'server-settings' | 'hosted' | 'link' | 'none';
  /** How settings reconnects it: as it was connected, or not at all. */
  reconnect: 'oauth' | 'server-settings' | 'link' | 'none';
  /**
   * The business opened the mailbox, so it keeps it when the member leaves (lib/teams). False
   * for the member's own logins, whose tokens or password must never pass to someone else.
   */
  heldByBusiness: boolean;
  /**
   * Its messages carry the folder they are in as a tag (`INBOX`, `SENT`, `SPAM`), so what was sent
   * from here or is junk is known, not guessed from a sender anyone can write.
   */
  tagsFolders: boolean;
  /**
   * What the app itself can hold for this mailbox before sending (lib/outbox): the undo time, and
   * mail for later. The held email goes without a web request, so the driver must send from its
   * stored login. `later` also shows the Scheduled folder; `sending.schedule` covers providers that
   * schedule themselves. For 'later' without 'undo' the app must first learn to read a send's answer
   * (`sendWithUndo`): it would say "Sent" of an email that waits.
   */
  holds: ('undo' | 'later')[];
  /**
   * The largest marketing email it sends, before encoding, in MB of 1,000,000 bytes (`tooLarge` in
   * lib/outreach/copies). Null when its mailboxes send none.
   */
  largestEmailMB: number | null;
  /**
   * The provider keeps the sender name and photo, so they are changed there; otherwise they are
   * kept here (`connection.name` and `picture`) and changed in settings.
   */
  keepsProfile: boolean;
  /** The provider's own page for changing the sender name and photo, if it has one. */
  profileUrl?: string;
  /** Its driver recalls threads for AI memory, so its mail can be read across inboxes or shared. */
  recall: boolean;
  /**
   * Outreach sending the provider manages, each piece shown only when declared: the Sending
   * folders, usage card, composer line, attachment text and Settings › Sending. Absent for
   * business mail, which then looks as it always has.
   */
  sending?: SendingCapabilities;
}

/** Where a pace limit counts sends: the whole rule, or per sender or recipient address or domain. */
export const RATE_LIMIT_SCOPES = [
  'rule',
  'from_address',
  'from_domain',
  'to_address',
  'to_domain',
] as const;
export type RateLimitScope = (typeof RATE_LIMIT_SCOPES)[number];

export interface SendingCapabilities {
  /** Mail held by sending hours or pace waits in a queue the member can see and send now. */
  queue: boolean;
  /** Sends can be set for later, at most this many days ahead; null when they cannot. */
  schedule: { maxDays: number } | null;
  /** Weekly hours mail may go out in. */
  sendingHours: boolean;
  /** Pace limits, by the scopes they can count in; null when there are none. */
  rateLimits: { scopes: RateLimitScope[] } | null;
  /** Attachments come with their text, readable without downloading. */
  attachmentText: boolean;
  /** Bounces, complaints and opt-outs are skipped on later sends. */
  suppressions: boolean;
}

/** What a mailbox's Durable Object gives a provider when it opens the mailbox. */
export interface MailboxHost {
  db: DB;
  /** The mailbox's own SQLite, for providers that keep a local index. */
  storage: LabelStorage;
}

export interface MailProvider {
  /** The `connection.providerId` value. */
  id: MailProviderId;
  capabilities: ProviderCapabilities;
  /** Opens the driver for one connection, loading whatever settings it needs. */
  open(connection: Connection, host: MailboxHost): Promise<MailManager>;
  /** OAuth providers only: the driver from tokens alone, for sign-in and token revocation. */
  oauthDriver?(auth: ManagerConfig['auth']): MailManager;
  /** Where its driver keeps mail in object storage (key prefixes), emptied with the mailbox. */
  stores?(connection: Connection): string[] | Promise<string[]>;
  /** API quota shown with sync status; `retryAt` is when a paused sync resumes. */
  quota?(connection: Connection): Promise<{ retryAt: number }>;
  /**
   * Hosting providers only: opens a new mailbox owned by `userId` at `address`, on a domain the
   * provider already hosts. Used when someone joins a business (lib/teams).
   */
  openMailbox?(input: {
    userId: string;
    address: string;
    domain: string;
    name?: string | null;
  }): Promise<{ id: string }>;
  /**
   * For a provider that keeps its own per-user state about a mailbox: called when lib/teams
   * gives the mailbox to another user, after the connection row moved, inside that transaction.
   * Must be idempotent: a failure rolls the move back and a retry calls it again.
   */
  transferMailbox?(input: { connectionId: string; toUserId: string }): Promise<void>;
  /**
   * Whether its mailboxes can have extra addresses on `domain`: any address there already reaches
   * us and can send, with nothing to set up. Absent where a mailbox has one address.
   */
  takesAddresses?(db: DB, domain: string): Promise<boolean>;
  /** What unregisterAddress will need of what goes with the mailbox, read before; kept as JSON. */
  addressRoute?(address: string): Promise<unknown>;
  /**
   * Stops the provider handling a removed mailbox's address: its route or link. `route` is
   * addressRoute's answer. Idempotent.
   */
  unregisterAddress?(address: string, route?: unknown): Promise<void>;
  /**
   * Drops the provider's records of `domains`, which no one has any more, and of the domains only
   * `userId` had, in the transaction that deletes `userId`.
   */
  dropDomains?(
    db: Pick<DB, 'delete' | 'select'>,
    left: { userId: string; domains: string[] },
  ): Promise<unknown>;
  /**
   * Ends what a business pays the provider for a person `removedBy` took out of it. Idempotent.
   * False when a plan bought only for that goes on renewing.
   */
  memberLeft?(input: {
    userId: string;
    organizationId: string;
    removedBy: string;
  }): Promise<boolean>;
  /**
   * Refuses, by throwing, to let `userId` delete their account while a plan bought for this
   * provider renews and nobody else could cancel it. Changes nothing.
   */
  assertCanLeave?(userId: string): Promise<void>;
  /**
   * Before `connectionIds` are deleted, with the account of `leaving` if given: returns what stops
   * renewing the plans bought only for them, run once they are gone (false when one goes on
   * renewing). Refuses as assertCanLeave does.
   */
  stopRenewal?(connectionIds: string[], leaving?: string): Promise<() => Promise<boolean>>;
  /**
   * For a provider that keeps its own list of who opted out: `organizationId`'s, or every
   * business's, all of it. Null names no business. Reads only; ours is lib/outreach/opt-outs.
   */
  optOuts?(organizationId?: string): Promise<(OptOut & { organizationId: string | null })[]>;
  /**
   * For a provider that keeps mail for later itself: stops the business's marketing email to these
   * bare addresses, what it already holds too. Idempotent.
   */
  addOptOuts?(organizationId: string, addresses: string[]): Promise<void>;
  /** Lets a suspended mailbox send again with a clean problem count; false if it was not suspended. */
  reactivate?(connectionId: string): Promise<boolean>;
  /**
   * Whether this deployment offers it for new mailboxes; absent means always.
   * Reads config only.
   */
  available?(env: ZeroEnv): boolean;
  /**
   * Takes a customer domain through the connect service for this provider's mail type
   * (lib/cloudflare-mail/connect-webhook.ts).
   */
  domainConnect?: {
    /**
     * Records the provider adds once the domain is live, relative to it ("@" is the domain):
     * connect holds a domain whose own records would clash with them.
     */
    reserved: ConnectRecord[];
    /** Finishes a setup started for this provider's mail type once connect says it is live. */
    live(session: ConnectLive, run: ConnectRun): Promise<Response>;
  };
  /** The provider's setup API (connect, settings), mounted at `connections.<id>`. */
  setup?: AnyTRPCRouter;
  inbound?: {
    /** Email Routing delivery. Returns false when the recipient is not this provider's. */
    email?(message: ForwardableEmailMessage, env: ZeroEnv): Promise<boolean>;
    /** Queues it consumes, by exact name (configured per environment). */
    queue?: { names: string[]; consume(batch: MessageBatch<unknown>): Promise<void> };
    /**
     * Served at POST /inbound/:providerId. Checks its own signature; `ctx` runs work after the
     * reply, and finds another provider to hand an event to (the registry, without importing it).
     */
    webhook?(
      request: Request,
      ctx: {
        waitUntil(work: Promise<unknown>): void;
        findProvider(id: string): MailProvider | undefined;
      },
    ): Promise<Response>;
  };
}

/**
 * Secrets and settings a provider reads from the worker env. Each provider declares its own:
 * `declare module './types' { interface ProviderEnv { MY_API_KEY?: string } }`.
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type
export interface ProviderEnv {}

/** The driver config of a connection's OAuth tokens, decrypted. */
export const tokenAuth = async (conn: Connection): Promise<ManagerConfig['auth']> => ({
  userId: conn.userId,
  accessToken: await openToken(conn.accessToken!, conn),
  refreshToken: await openToken(conn.refreshToken!, conn),
  email: conn.email,
  connectionId: conn.id,
});

/** Whether the login provider `id` is configured, so its mailboxes can be signed in to. */
export const oauthConfigured = (id: MailProviderId, env: ZeroEnv) => {
  // The env's text settings: the shape the auth provider helpers read.
  const vars = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  return authProviders(vars).some(
    (provider) => provider.id === id && isProviderEnabled(provider, vars),
  );
};
