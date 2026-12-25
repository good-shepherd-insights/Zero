import {
  pgTableCreator,
  text,
  timestamp,
  boolean,
  integer,
  jsonb,
  primaryKey,
  unique,
  index,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import type { AgentPermission } from '../lib/outside-agents/config';
import { defaultUserSettings } from '../lib/schemas';
import type { OptOut } from '../lib/driver/types';
import { sql } from 'drizzle-orm';

export const createTable = pgTableCreator((name) => `mail0_${name}`);

export const user = createTable('user', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull(),
  image: text('image'),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
  defaultConnectionId: text('default_connection_id'),
  customPrompt: text('custom_prompt'),
  phoneNumber: text('phone_number').unique(),
  phoneNumberVerified: boolean('phone_number_verified'),
});

export const session = createTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    /** Better Auth organization plugin: the organization the session acts in. */
    activeOrganizationId: text('active_organization_id'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
  },
  (t) => [
    index('session_user_id_idx').on(t.userId),
    index('session_expires_at_idx').on(t.expiresAt),
  ],
);

export const account = createTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (t) => [
    index('account_user_id_idx').on(t.userId),
    index('account_provider_user_id_idx').on(t.providerId, t.userId),
    index('account_expires_at_idx').on(t.accessTokenExpiresAt),
  ],
);

export const userHotkeys = createTable(
  'user_hotkeys',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => user.id, { onDelete: 'cascade' }),
    shortcuts: jsonb('shortcuts').notNull(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (t) => [index('user_hotkeys_shortcuts_idx').on(t.shortcuts)],
);

export const verification = createTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [
    index('verification_identifier_idx').on(t.identifier),
    index('verification_expires_at_idx').on(t.expiresAt),
  ],
);

export const earlyAccess = createTable(
  'early_access',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull().unique(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    isEarlyAccess: boolean('is_early_access').notNull().default(false),
    hasUsedTicket: text('has_used_ticket').default(''),
  },
  (t) => [index('early_access_is_early_access_idx').on(t.isEarlyAccess)],
);

export const connection = createTable(
  'connection',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    name: text('name'),
    picture: text('picture'),
    /**
     * OAuth providers: the provider access token. IMAP: a non-secret marker (password auth) or
     * the XOAUTH2 access token. `null` means the connection must be reauthorized.
     */
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    scope: text('scope').notNull().default(''),
    // Any id in lib/mail-providers; the registry rejects ids it does not know.
    providerId: text('provider_id').notNull(),
    /** The kind of mail it sends (lib/mail-types); null is its provider's usual one. */
    mailType: text('mail_type'),
    expiresAt: timestamp('expires_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (t) => [
    unique().on(t.userId, t.email),
    index('connection_user_id_idx').on(t.userId),
    index('connection_expires_at_idx').on(t.expiresAt),
    index('connection_provider_id_idx').on(t.providerId),
  ],
);

/** Server settings and encrypted credentials for `providerId = 'imap'` connections. */
export const connectionImap = createTable('connection_imap', {
  connectionId: text('connection_id')
    .primaryKey()
    .references(() => connection.id, { onDelete: 'cascade' }),
  imapHost: text('imap_host').notNull(),
  imapPort: integer('imap_port').notNull(),
  imapSecurity: text('imap_security').$type<'tls' | 'starttls'>().notNull(),
  imapUsername: text('imap_username').notNull(),
  smtpHost: text('smtp_host').notNull(),
  smtpPort: integer('smtp_port').notNull(),
  smtpSecurity: text('smtp_security').$type<'tls' | 'starttls'>().notNull(),
  smtpUsername: text('smtp_username').notNull(),
  authMethod: text('auth_method').$type<'password' | 'xoauth2'>().notNull(),
  /** XOAUTH2 only: which OAuth provider issued the tokens (used for refresh). */
  oauthProvider: text('oauth_provider').$type<'google' | 'microsoft'>(),
  /** AES-GCM ciphertext of the password (password auth) or refresh token (XOAUTH2). */
  encryptedSecret: text('encrypted_secret').notNull(),
  iv: text('iv').notNull(),
  keyVersion: integer('key_version').notNull(),
  /** Whether the SMTP server files sent mail into the Sent folder by itself. */
  serverSavesSent: boolean('server_saves_sent').notNull().default(false),
  capabilities: jsonb('capabilities').$type<string[]>(),
  status: text('status').$type<'active' | 'auth_failed' | 'disabled'>().notNull().default('active'),
  lastError: text('last_error'),
  lastSyncAt: timestamp('last_sync_at'),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
});

/**
 * Tenant record of a mailbox hosted here, whichever provider carries its mail (the connection's
 * `providerId`). Inbound mail is routed by `address`; abuse state lives here.
 */
export const hostedMailbox = createTable(
  'hosted_mailbox',
  {
    /** Full lowercase address; unique across all tenants. */
    address: text('address').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .unique()
      .references(() => connection.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    /** `pending`: opened at sign-up before its domain is live; no mail in or out until then. */
    status: text('status').$type<'pending' | 'active' | 'suspended'>().notNull().default('active'),
    // shortcut: unused since send limits moved to business pools (lib/usage); kept with defaults
    // so a worker from before that still opens mailboxes mid-deploy. Drop once every
    // environment runs the pooled worker.
    dailySendLimit: integer('daily_send_limit').notNull().default(10),
    monthlySendLimit: integer('monthly_send_limit').notNull().default(100),
    // shortcut: unused since problems are counted from hosted_delivery_event; kept for a worker from
    // before that. Drop once every environment runs a worker that counts from there.
    deliveryProblems: integer('delivery_problems').notNull().default(0),
    /** For a person's own linked account: the business paying for it; null once they left it. */
    payerId: text('payer_id').references(() => organization.id, { onDelete: 'set null' }),
    /** The provider's id for the linked account; null once the link has ended. */
    linkedId: text('linked_id').unique(),
    /** Where a linked account signs in; null for every mailbox that isn't one. */
    linkedAccount: text('linked_account').$type<'google' | 'microsoft'>(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (t) => [index('hosted_mailbox_domain_idx').on(t.domain)],
);

/**
 * Extra addresses of hosted mailboxes, beside the main one (hosted_mailbox.address). A deleted one
 * stays a while, so nobody else gets its mail (lib/cloudflare-mail/extra-addresses.ts).
 */
export const hostedAddress = createTable(
  'hosted_address',
  {
    /** Full lowercase address; never also a hosted_mailbox.address. */
    address: text('address').primaryKey(),
    /** Null once its mailbox is gone. */
    connectionId: text('connection_id').references(() => connection.id, { onDelete: 'set null' }),
    /** The sender name, when not the mailbox's own. */
    name: text('name'),
    /** New mail goes out from it; at most one of a mailbox's, none for the main address. */
    isDefault: boolean('is_default').notNull().default(false),
    createdAt: timestamp('created_at').notNull(),
    deletedAt: timestamp('deleted_at'),
  },
  (t) => [
    index('hosted_address_connection_id_idx').on(t.connectionId),
    uniqueIndex('hosted_address_default_idx')
      .on(t.connectionId)
      .where(sql`${t.isDefault}`),
  ],
);

/**
 * Delivery problems the sending provider reported, by event id so a redelivered event counts once
 * (recordDeliveryProblem). Swept after HOSTED_DELIVERY_EVENT_RETENTION_DAYS.
 */
export const hostedDeliveryEvent = createTable(
  'hosted_delivery_event',
  {
    eventId: text('event_id').primaryKey(),
    /** The mailbox it counts against; null once that one was reactivated. */
    connectionId: text('connection_id'),
    createdAt: timestamp('created_at').notNull(),
  },
  (t) => [index('hosted_delivery_event_connection_id_idx').on(t.connectionId)],
);

/**
 * A customer domain being set up for hosted mail. `state` is written by the domain setup
 * provider (see lib/cloudflare-mail/domains.ts); mailboxes can only be created once `live`.
 */
export const cloudflareMailDomain = createTable('cloudflare_mail_domain', {
  domain: text('domain').primaryKey(),
  /** Who claimed or connected it; null once their account is gone, the domain working on. */
  userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
  state: text('state').$type<'pending' | 'live' | 'failed'>().notNull().default('pending'),
  /** Provider-specific progress (zone id, required DNS records, last error). */
  details: jsonb('details'),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
});

/**
 * A connect domain setup this app started, and the mail type it was started for: connect's
 * `domain.live` names the session, and the type's provider finishes it (connect-webhook.ts).
 */
export const connectSession = createTable('connect_session', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' }),
  mailType: text('mail_type').notNull(),
  createdAt: timestamp('created_at').notNull(),
});

/**
 * Better Auth organization plugin tables (lib/teams). A business is an organization; it owns
 * every domain in `organization_domain`, and each member owns their own mailbox on one of them.
 */
export const organization = createTable('organization', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  /** Unique handle: the first domain the business had. Its domains are organization_domain's. */
  slug: text('slug').notNull().unique(),
  logo: text('logo'),
  metadata: text('metadata'),
  /** Put under every email from the organization's mailboxes, as HTML; null until one is written. */
  signature: text('signature'),
  /** Put at the end of every marketing email from the organization; none goes out without it. */
  postalAddress: text('postal_address'),
  createdAt: timestamp('created_at').notNull(),
});

/**
 * People who no longer want marketing email from a business. No marketing mailbox of the business
 * may write to them, whichever provider sends it.
 */
export const outreachOptOut = createTable(
  'outreach_opt_out',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** The bare address, in lower case. */
    address: text('address').notNull(),
    reason: text('reason').$type<OptOut['reason']>().notNull(),
    createdAt: timestamp('created_at').notNull(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.address] })],
);

/** The business a Zitadel organization signs in to (lib/zitadel.ts), written at its owner's first sign-in. */
export const zitadelOrganization = createTable('zitadel_organization', {
  zitadelOrgId: text('zitadel_org_id').primaryKey(),
  organizationId: text('organization_id')
    .notNull()
    .unique()
    .references(() => organization.id, { onDelete: 'cascade' }),
});

/** What a business's paid add-ons wait for: a cancel, or an account being linked (lib/usage/add-ons). */
export const addOnState = createTable(
  'add_on_state',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    planId: text('plan_id').notNull(),
    /** Since when nothing may need it. */
    unusedAt: timestamp('unused_at'),
    /** Someone is linking an account it would pay for, until then at the latest. */
    linkingUntil: timestamp('linking_until'),
    /** When its owners were told it still renews though unused. */
    notifiedAt: timestamp('notified_at'),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.planId] })],
);

export const member = createTable(
  'member',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: timestamp('created_at').notNull(),
  },
  (t) => [unique().on(t.organizationId, t.userId), index('member_user_id_idx').on(t.userId)],
);

export const invitation = createTable(
  'invitation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** The address the invitee will have on the domain; they sign in with it. */
    email: text('email').notNull(),
    role: text('role'),
    status: text('status').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    /** Null once the sender's account is gone: the invite stays open. */
    inviterId: text('inviter_id').references(() => user.id, { onDelete: 'set null' }),
    /** Not Better Auth's: where the invite is emailed (the new address can't receive yet). */
    sendTo: text('send_to'),
    /** Not Better Auth's: the invitee's name as the admin typed it. */
    name: text('name'),
  },
  (t) => [index('invitation_organization_id_idx').on(t.organizationId)],
);

/**
 * A removed member's mailbox, now held by the admin who removed them. Once the address is
 * released, whoever is invited to it next takes the mailbox over, mail and all.
 */
export const handover = createTable(
  'handover',
  {
    connectionId: text('connection_id')
      .primaryKey()
      .references(() => connection.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** The removed member; null once their account is gone and the address is released. */
    removedUserId: text('removed_user_id').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('handover_organization_id_idx').on(t.organizationId)],
);

/** A domain and the business that owns it; a business owns any number. Not Better Auth's. */
export const organizationDomain = createTable(
  'organization_domain',
  {
    domain: text('domain').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** The mail provider that hosts the domain and opens mailboxes on it. */
    mailProvider: text('mail_provider').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [index('organization_domain_organization_id_idx').on(t.organizationId)],
);

/** Recipients sent to per pool per UTC day (YYYY-MM-DD); see lib/usage. This month's days only. */
export const sendUsage = createTable(
  'send_usage',
  {
    poolId: text('pool_id').notNull(),
    day: text('day').notNull(),
    sent: integer('sent').notNull(),
  },
  (t) => [primaryKey({ columns: [t.poolId, t.day] })],
);

/**
 * send_usage split by the mailbox (connection id) that sent, for the admin breakdown and the
 * per-mailbox limits (send-plans.json `mailboxLimits`). No foreign key: a mailbox's sends still
 * count once it is gone.
 */
export const sendUsageSender = createTable(
  'send_usage_sender',
  {
    poolId: text('pool_id').notNull(),
    day: text('day').notNull(),
    mailboxId: text('mailbox_id').notNull(),
    count: integer('count').notNull(),
  },
  (t) => [primaryKey({ columns: [t.poolId, t.day, t.mailboxId] })],
);

export const summary = createTable(
  'summary',
  {
    messageId: text('message_id').notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connection.id, { onDelete: 'cascade' }),
    saved: boolean('saved').notNull().default(false),
    tags: text('tags'),
    suggestedReply: text('suggested_reply'),
  },
  // Message ids repeat across mailboxes, so a summary is keyed by both.
  (t) => [
    primaryKey({ columns: [t.connectionId, t.messageId] }),
    index('summary_connection_id_idx').on(t.connectionId),
    index('summary_connection_id_saved_idx').on(t.connectionId, t.saved),
    index('summary_saved_idx').on(t.saved),
  ],
);

// Testing
export const note = createTable(
  'note',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    threadId: text('thread_id').notNull(),
    content: text('content').notNull(),
    color: text('color').notNull().default('default'),
    isPinned: boolean('is_pinned').default(false),
    order: integer('order').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('note_user_id_idx').on(t.userId),
    index('note_thread_id_idx').on(t.threadId),
    index('note_user_thread_idx').on(t.userId, t.threadId),
    index('note_is_pinned_idx').on(t.isPinned),
  ],
);

export const userSettings = createTable('user_settings', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' })
    .unique(),
  settings: jsonb('settings').notNull().default(defaultUserSettings),
  createdAt: timestamp('created_at').notNull(),
  updatedAt: timestamp('updated_at').notNull(),
});

export const writingStyleMatrix = createTable(
  'writing_style_matrix',
  {
    connectionId: text()
      .notNull()
      .references(() => connection.id, { onDelete: 'cascade' }),
    numMessages: integer().notNull(),
    // TODO: way too much pain to get this type to work,
    // revisit later
    style: jsonb().$type<unknown>().notNull(),
    updatedAt: timestamp()
      .defaultNow()
      .notNull()
      .$onUpdate(() => new Date()),
  },
  (table) => {
    return [
      primaryKey({
        columns: [table.connectionId],
      }),
      index('writing_style_matrix_style_idx').on(table.style),
    ];
  },
);

export const jwks = createTable(
  'jwks',
  {
    id: text('id').primaryKey(),
    publicKey: text('public_key').notNull(),
    privateKey: text('private_key').notNull(),
    createdAt: timestamp('created_at').notNull(),
    expiresAt: timestamp('expires_at'),
    alg: text('alg'),
    crv: text('crv'),
  },
  (t) => [index('jwks_created_at_idx').on(t.createdAt)],
);

export const oauthApplication = createTable(
  'oauth_application',
  {
    id: text('id').primaryKey(),
    name: text('name'),
    icon: text('icon'),
    metadata: text('metadata'),
    clientId: text('client_id').unique(),
    clientSecret: text('client_secret'),
    redirectURLs: text('redirect_u_r_ls'),
    type: text('type'),
    disabled: boolean('disabled'),
    userId: text('user_id'),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [
    index('oauth_application_user_id_idx').on(t.userId),
    index('oauth_application_disabled_idx').on(t.disabled),
  ],
);

export const oauthAccessToken = createTable(
  'oauth_access_token',
  {
    id: text('id').primaryKey(),
    accessToken: text('access_token').unique(),
    refreshToken: text('refresh_token').unique(),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    clientId: text('client_id'),
    userId: text('user_id'),
    scopes: text('scopes'),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at'),
  },
  (t) => [
    index('oauth_access_token_user_id_idx').on(t.userId),
    index('oauth_access_token_client_id_idx').on(t.clientId),
    index('oauth_access_token_expires_at_idx').on(t.accessTokenExpiresAt),
  ],
);

export const oauthConsent = createTable(
  'oauth_consent',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id'),
    userId: text('user_id'),
    scopes: text('scopes'),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at'),
    consentGiven: boolean('consent_given'),
  },
  (t) => [
    index('oauth_consent_user_id_idx').on(t.userId),
    index('oauth_consent_client_id_idx').on(t.clientId),
    index('oauth_consent_given_idx').on(t.consentGiven),
  ],
);

export const emailTemplate = createTable(
  'email_template',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    subject: text('subject'),
    body: text('body'),
    to: jsonb('to').$type<string[]>(),
    cc: jsonb('cc').$type<string[]>(),
    bcc: jsonb('bcc').$type<string[]>(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [
    index('idx_mail0_email_template_user_id').on(t.userId),
    unique('mail0_email_template_user_id_name_unique').on(t.userId, t.name),
  ],
);

/** A business's own context for the AI, one row per kind (lib/ai/context/context.json). */
export const orgContext = createTable(
  'org_context',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    body: text('body').notNull(),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organizationId, t.kind] })],
);

/** What the AI knows for one mailbox; it stays with the mailbox when the mailbox changes hands. */
export const mailboxMemory = createTable(
  'mailbox_memory',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => connection.id, { onDelete: 'cascade' }),
    /** The writer's own name for the fact: writing the same key again replaces it. */
    key: text('key').notNull(),
    fact: text('fact').notNull(),
    source: text('source').$type<'user' | 'agent'>().notNull(),
    /** The thread the fact was drawn from; null for one the user or chat wrote. */
    threadId: text('thread_id'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.connectionId, t.key] })],
);

/** Another of the holder's mailboxes this one's AI may always read; read only while one user holds both. */
export const mailboxGrant = createTable(
  'mailbox_grant',
  {
    connectionId: text('connection_id')
      .notNull()
      .references(() => connection.id, { onDelete: 'cascade' }),
    readsConnectionId: text('reads_connection_id')
      .notNull()
      .references(() => connection.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.connectionId, t.readsConnectionId] })],
);

/** A fact, thread or label a mailbox shares with its business; read only while the mailbox is in it. */
export const orgShare = createTable(
  'org_share',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connection.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    /** The fact's key, the thread id or the label id. */
    ref: text('ref').notNull(),
    sharedBy: text('shared_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.connectionId, t.kind, t.ref] }),
    index('org_share_organization_id_idx').on(t.organizationId),
  ],
);

/** One person's consent for one outside agent; read on every call the agent makes (lib/outside-agents). */
export const agentGrant = createTable(
  'agent_grant',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** What the agent calls itself. */
    name: text('name').notNull(),
    /** The domain that vouches for that name; null when nothing does. */
    publisher: text('publisher'),
    permissions: jsonb('permissions').$type<AgentPermission[]>().notNull(),
    createdAt: timestamp('created_at').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    /** When the person removed it. */
    endedAt: timestamp('ended_at'),
  },
  (t) => [index('agent_grant_user_id_idx').on(t.userId)],
);

/** A mailbox a grant covers, only while the grant's person still holds it. */
export const agentGrantMailbox = createTable(
  'agent_grant_mailbox',
  {
    grantId: text('grant_id')
      .notNull()
      .references(() => agentGrant.id, { onDelete: 'cascade' }),
    connectionId: text('connection_id')
      .notNull()
      .references(() => connection.id, { onDelete: 'cascade' }),
  },
  (t) => [
    primaryKey({ columns: [t.grantId, t.connectionId] }),
    index('agent_grant_mailbox_connection_id_idx').on(t.connectionId),
  ],
);

/** What an outside agent asked for and how it ended; never what the mail said. */
export const agentCall = createTable(
  'agent_call',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => agentGrant.id, { onDelete: 'cascade' }),
    action: text('action').notNull(),
    /** `done`, or the reason it was refused or failed. */
    outcome: text('outcome').notNull(),
    createdAt: timestamp('created_at').notNull(),
  },
  (t) => [
    index('agent_call_grant_id_created_at_idx').on(t.grantId, t.createdAt),
    index('agent_call_created_at_idx').on(t.createdAt),
  ],
);
