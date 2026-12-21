import type { ProviderEnv } from './lib/mail-providers/types';
import type { ZeroAgent, ZeroDriver } from './routes/agent';
import type { RateLimiter } from './routes/rate-limiter';
import type { GmailQuota } from './routes/gmail-quota';
import type { WorkflowRunner, ZeroDB } from './main';
import { env as _env } from 'cloudflare:workers';
import type { QueryableHandler } from 'dormroom';
import type { ZitadelEnv } from './lib/zitadel';
import type { BillingEnv } from './lib/billing';
import type { Reader } from '@zero/reader';

export type ZeroEnv = ProviderEnv &
  ZitadelEnv &
  BillingEnv & {
    GMAIL_QUOTA: DurableObjectNamespace<GmailQuota>;
    RATE_LIMITER: DurableObjectNamespace<RateLimiter>;
    GMAIL_PROJECT_QUOTA_PER_MINUTE?: string;
    GMAIL_MAILBOX_QUOTA_PER_MINUTE?: string;
    /** The billing provider that assigns plans (lib/usage); unset: none, so nothing waits on payment. */
    BILLING_PROVIDER?: string;
    /** Days of send counts kept (lib/usage); at least 31, default 62. */
    SEND_USAGE_RETENTION_DAYS?: string;
    /** The cron trigger (wrangler.jsonc) that runs the send-usage sweep; the others run the rest. */
    USAGE_SWEEP_CRON?: string;
    ZERO_DRIVER: DurableObjectNamespace<ZeroDriver & QueryableHandler>;
    ZERO_DB: DurableObjectNamespace<ZeroDB>;
    ZERO_AGENT: DurableObjectNamespace<ZeroAgent>;
    WORKFLOW_RUNNER: DurableObjectNamespace<WorkflowRunner & QueryableHandler>;
    HYPERDRIVE: { connectionString: string };
    snoozed_emails: KVNamespace;
    gmail_sub_age: KVNamespace;
    subscribe_queue: Queue;
    AI: Ai;
    /** The website reader worker (apps/reader); unset, sign-up asks about the business instead. */
    READER?: Service<Reader>;
    prompts_storage: KVNamespace;
    NODE_ENV: 'local' | 'development' | 'production';
    JWT_SECRET: 'secret';
    ELEVENLABS_API_KEY: '1234567890';
    /** 'true' shuts the voice service's calls (routes/ai.ts); unset, they still need VOICE_SECRET. */
    DISABLE_CALLS?: string;
    DROP_AGENT_TABLES: 'false';
    THREAD_SYNC_MAX_COUNT: '5' | '20' | '10';
    THREAD_SYNC_LOOP: 'false' | 'true';
    /** 'true' is the kill switch for every AI thread workflow (pipelines.ts); unset runs them. */
    DISABLE_WORKFLOWS?: string;
    AUTORAG_ID: '';
    CLOUDFLARE_ACCOUNT_ID: '';
    CLOUDFLARE_API_TOKEN: '';
    BASE_URL: string;
    VITE_PUBLIC_APP_URL: string;
    DATABASE_URL: string;
    BETTER_AUTH_SECRET: string;
    BETTER_AUTH_URL: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string;
    RESEND_API_KEY: string;
    VITE_PUBLIC_POSTHOG_KEY: string;
    VITE_PUBLIC_POSTHOG_HOST: string;
    COOKIE_DOMAIN: string;
    BETTER_AUTH_TRUSTED_ORIGINS: string;
    GITHUB_CLIENT_ID: string;
    GITHUB_CLIENT_SECRET: string;
    GOOGLE_REDIRECT_URI: string;
    GOOGLE_APPLICATION_CREDENTIALS: string;
    HISTORY_OFFSET: string;
    ZERO_CLIENT_ID: string;
    ZERO_CLIENT_SECRET: string;
    VITE_PUBLIC_BACKEND_URL: string;
    REDIS_URL: string;
    REDIS_TOKEN: string;
    BRAIN_URL: string;
    COMPOSIO_API_KEY: string;
    GROQ_API_KEY: string;
    EARLY_ACCESS_ENABLED: string;
    GOOGLE_GENERATIVE_AI_API_KEY: string;
    AUTUMN_SECRET_KEY: string;
    AI_SYSTEM_PROMPT: string;
    TWILIO_ACCOUNT_SID: string;
    TWILIO_AUTH_TOKEN: string;
    TWILIO_PHONE_NUMBER: string;
    VITE_PUBLIC_ELEVENLABS_AGENT_ID: string;
    REACT_SCAN: string;
    MICROSOFT_CLIENT_ID: string;
    MICROSOFT_CLIENT_SECRET: string;
    VOICE_SECRET?: string;
    ARCADE_API_KEY: string;
    /** This env's AI Gateway: every model call goes through it. */
    AI_GATEWAY_ID: string;
    /** "on" where this env's AI Gateway can pay for web searches (credits or a stored key). */
    AI_WEB_SEARCH?: string;
    GOOGLE_S_ACCOUNT: string;
    GOOGLE_SERVICE_ACCOUNT?: string;
    GMAIL_PUSH_URL?: string;
    /** The Sentry project client crash reports go on to; unset, they are only logged here. */
    SENTRY_DSN?: string;
    AXIOM_API_TOKEN: string;
    AXIOM_DATASET: string;
    /**
     * Comma-separated `version:base64Key` pairs of 32-byte AES-256-GCM keys for IMAP/SMTP
     * credentials, e.g. `2:...,1:...`. The highest version encrypts; any listed version decrypts.
     */
    CREDENTIALS_ENCRYPTION_KEYS?: string;
    /** `'true'` enables adding IMAP/SMTP connections. */
    IMAP_ENABLED?: string;
    /**
     * `'false'` disables IMAP IDLE push (mailboxes then only poll every minute). IDLE runs
     * only while the user is active, on servers that advertise the IDLE capability.
     */
    IMAP_IDLE_ENABLED?: string;
    /** Cloudflare Email Sending binding (shared account) for hosted mailboxes. */
    SEND_EMAIL?: SendEmail;
    /** Comma-separated operator-provisioned domains anyone can take a hosted address on. */
    CLOUDFLARE_MAIL_SHARED_DOMAINS?: string;
    /**
     * Token to route mail: Zone Read + Email Routing Rules Write for shared-domain addresses; with
     * connect, also Zone Settings Read/Write + Email Sending Read/Write on all account zones.
     * Event subscriptions use CLOUDFLARE_SENDING_EVENTS_TOKEN instead (lib/mail-providers/cloudflare).
     */
    CLOUDFLARE_MAIL_ROUTING_TOKEN?: string;
    /** connect (domain setup service) base URL; with CONNECT_API_KEY it runs customer-domain setup. */
    CONNECT_URL?: string;
    CONNECT_API_KEY?: string;
    /** Verifies connect's webhooks at POST /inbound/cloudflare. */
    CONNECT_WEBHOOK_SECRET?: string;
    /** Name of the worker that receives inbound mail (this worker). */
    CLOUDFLARE_MAIL_WORKER?: string;
    /** Sender of the welcome message filed in each new hosted mailbox; unset sends none. */
    CLOUDFLARE_MAIL_WELCOME_FROM?: string;
    /** Product name used in hosted-mailbox messages such as the welcome. */
    CLOUDFLARE_MAIL_BRAND_NAME?: string;
    THREADS_BUCKET: R2Bucket;
    thread_queue: Queue;
    VECTORIZE: VectorizeIndex;
    VECTORIZE_MESSAGE: VectorizeIndex;
  };

const env = _env as unknown as ZeroEnv;
export { env };
