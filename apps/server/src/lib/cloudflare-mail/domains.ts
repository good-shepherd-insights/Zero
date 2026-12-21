/**
 * Domain setup behind a small interface, so a standalone domain-connect service can replace
 * the built-in one without touching mail code. Signup only ever calls `start` and `status`;
 * a provider reports "domain is live" by returning `state: 'live'` (and persisting it).
 */
import { cloudflareMailDomain } from '../../db/schema';
import type { ZeroEnv } from '../../env';
import { eq, ne } from 'drizzle-orm';
import type { DB } from '../../db';
import { z } from 'zod';

export interface DnsRecord {
  type: 'MX' | 'TXT' | 'CNAME';
  name: string;
  value: string;
  priority?: number;
}

interface DomainStatus {
  domain: string;
  state: 'pending' | 'live' | 'failed';
  /** Records the customer must publish (empty when we manage their DNS). */
  records: DnsRecord[];
  /** Shared domains take addresses from any user; others belong to `ownerId`. */
  shared: boolean;
  ownerId: string | null;
  /** When the owner last claimed it (pending) or it went live, where the provider knows. */
  since?: Date;
}

/** The owner confirmed taking a domain's mail from the server it uses now (switchesMail). */
export type MailSwitchConsent = { switchMail: true };

export interface DomainSetupProvider {
  start(domain: string, userId: string): Promise<DomainStatus>;
  status(domain: string): Promise<DomainStatus | null>;
  /** Makes inbound mail for a new address on a live domain reach the mail worker. */
  registerAddress(address: string): Promise<void>;
  /**
   * Hosted setup that starts before the customer names a domain: the page it returns asks for
   * it, and the provider reports the domain (owned by `userId`) once it is live.
   */
  begin?(
    user: { id: string; email: string; name?: string },
    consent?: MailSwitchConsent,
  ): Promise<{ setupUrl: string }>;
}

/** The settings domain setup reads, each optional; documented on ZeroEnv. */
type DomainSetupEnv = Partial<
  Pick<
    ZeroEnv,
    | 'CONNECT_URL'
    | 'CONNECT_API_KEY'
    | 'CONNECT_WEBHOOK_SECRET'
    | 'VITE_PUBLIC_APP_URL'
    | 'CLOUDFLARE_MAIL_SHARED_DOMAINS'
    | 'CLOUDFLARE_MAIL_ROUTING_TOKEN'
    | 'CLOUDFLARE_MAIL_WORKER'
  >
>;

/** The numeric `errors[].code`s of a Cloudflare-style error body; its message text is left out. */
export const errorCodesOf = (body: unknown): number[] => {
  const errors = body && typeof body === 'object' && 'errors' in body ? body.errors : [];
  return Array.isArray(errors)
    ? errors.flatMap((error: unknown) => {
        const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
        return typeof code === 'number' && Number.isFinite(code) ? [code] : [];
      })
    : [];
};

const codesText = (body: unknown) => errorCodesOf(body).join(', ') || 'none';

/** Longest a Cloudflare or connect API call may take. */
const TIMEOUT_MS = 10_000;

const apiBody = z.object({ success: z.literal(true), result: z.unknown() });

/** One Cloudflare v4 API call; `result` is checked against `schema`. Errors carry codes only. */
export const cloudflareApi = async <T>(
  token: string,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> => {
  const response = await fetch(`https://api.cloudflare.com/client/v4${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    signal: init?.signal ?? AbortSignal.timeout(TIMEOUT_MS),
  });
  const body: unknown = await response.json().catch(() => null);
  const ok = apiBody.safeParse(body);
  if (!response.ok || !ok.success)
    throw new Error(`Cloudflare API ${path} failed: codes ${codesText(body)}`);
  const result = schema.safeParse(ok.data.result);
  if (!result.success) throw new Error(`Cloudflare API ${path}: unexpected result`);
  return result.data;
};

/**
 * Email Routing has no subdomain catch-all, so each address on a shared (sub)domain gets a
 * literal rule to the mail worker. Customer domains are whole zones and use a catch-all,
 * set by whichever provider onboards them.
 */
const addRoutingRule = async (env: DomainSetupEnv, domain: string, address: string) => {
  const token = env.CLOUDFLARE_MAIL_ROUTING_TOKEN;
  if (!token || !env.CLOUDFLARE_MAIL_WORKER)
    throw new Error('Mail routing is not configured (CLOUDFLARE_MAIL_ROUTING_TOKEN / _WORKER)');
  const labels = domain.split('.');
  let zoneId: string | undefined;
  for (let i = 0; i < labels.length - 1 && !zoneId; i++) {
    const zones = await cloudflareApi(
      token,
      `/zones?name=${encodeURIComponent(labels.slice(i).join('.'))}`,
      z.array(z.object({ id: z.string() })),
    );
    zoneId = zones[0]?.id;
  }
  if (!zoneId) throw new Error(`No Cloudflare zone found for ${domain}`);
  await cloudflareApi(token, `/zones/${zoneId}/email/routing/rules`, z.unknown(), {
    method: 'POST',
    body: JSON.stringify({
      name: `mailbox ${address}`,
      enabled: true,
      matchers: [{ type: 'literal', field: 'to', value: address }],
      actions: [{ type: 'worker', value: [env.CLOUDFLARE_MAIL_WORKER] }],
    }),
  });
};

/** Cloudflare Email Routing's MX and SPF, relative to the domain ("@"): the one copy. */
const MAIL_RECORDS: DnsRecord[] = [
  ...[1, 2, 3].map((n) => ({
    type: 'MX' as const,
    name: '@',
    value: `route${n}.mx.cloudflare.net`,
    priority: 10 * n,
  })),
  { type: 'TXT', name: '@', value: 'v=spf1 include:_spf.mx.cloudflare.net ~all' },
];

/** The first mail server the domain uses that is not Email Routing, or null: switching takes its mail. */
export const otherMailHost = (hosts: string[]) =>
  hosts.find(
    (host) => !MAIL_RECORDS.some((record) => record.type === 'MX' && record.value === host),
  ) ?? null;

export const normalizeDomain = (domain: string) => domain.trim().toLowerCase().replace(/\.$/, '');

/** Role addresses (RFC 2142) and other system names: reserved on every shared domain. */
const ROLE_LOCAL_PARTS = [
  'abuse',
  'admin',
  'administrator',
  'hostmaster',
  'info',
  'marketing',
  'noc',
  'postmaster',
  'root',
  'sales',
  'security',
  'support',
  'webmaster',
  'www',
  'mailer-daemon',
  'no-reply',
  'noreply',
];

/**
 * Whether no user may take `address` on its domain: a shared domain's role addresses, the
 * welcome sender, and CLOUDFLARE_MAIL_RESERVED_LOCAL_PARTS (comma-separated, added to the roles).
 */
export const isReservedAddress = (
  env: Pick<
    ZeroEnv,
    | 'CLOUDFLARE_MAIL_SHARED_DOMAINS'
    | 'CLOUDFLARE_MAIL_RESERVED_LOCAL_PARTS'
    | 'CLOUDFLARE_MAIL_WELCOME_FROM'
  >,
  address: string,
) => {
  const [localPart = '', domain = ''] = address.toLowerCase().split('@');
  if (!domainList(env.CLOUDFLARE_MAIL_SHARED_DOMAINS).includes(normalizeDomain(domain)))
    return false;
  const configured = (env.CLOUDFLARE_MAIL_RESERVED_LOCAL_PARTS ?? '').split(',');
  const welcome = env.CLOUDFLARE_MAIL_WELCOME_FROM?.split('@')[0] ?? '';
  return [...ROLE_LOCAL_PARTS, ...configured, welcome]
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .includes(localPart);
};

/** A comma-separated domain list from config, normalized, blanks dropped. */
export const domainList = (value: string | undefined) =>
  (value ?? '').split(',').map(normalizeDomain).filter(Boolean);

/**
 * Gives `userId` the pending claim on `domain`, taking over anyone else's: a pending claim proves
 * nothing, so it never locks the real owner out. A live domain is never touched. Going live
 * needs proof (connect's zone, or an operator), and whoever marks a row live must set its
 * userId in the same write.
 */
export const claimPending = (db: Pick<DB, 'insert'>, domain: string, userId: string) => {
  const now = new Date();
  return db
    .insert(cloudflareMailDomain)
    .values({ domain, userId, state: 'pending', createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: cloudflareMailDomain.domain,
      set: { userId, updatedAt: now },
      setWhere: ne(cloudflareMailDomain.state, 'live'),
    });
};

/**
 * Manual setup: shared domains (operator-provisioned, from config) are live; a customer domain
 * is recorded as pending with the records it needs, and an operator (or a later provider)
 * marks it live after onboarding it to Email Routing and Email Sending.
 */
export class ManualDomainSetup implements DomainSetupProvider {
  /**
   * Whether setup may replace mail the domain already gets elsewhere once its owner confirms.
   * shortcut: off for every provider, as connect refuses a domain whose MX or SPF clash (its
   * session.ts clashError); override it in ConnectDomainSetup when connect takes a confirmed
   * switch (docs/connect-mail-switch.md).
   */
  static readonly switchesMail: boolean = false;

  constructor(
    protected db: DB,
    protected env: DomainSetupEnv,
    private sharedDomains: string[],
  ) {}

  async registerAddress(address: string) {
    const domain = normalizeDomain(address.split('@')[1] ?? '');
    // Customer zones route everything with a catch-all; only shared domains need a rule.
    if (this.sharedDomains.includes(domain)) await addRoutingRule(this.env, domain, address);
  }

  private requiredRecords(domain: string): DnsRecord[] {
    return [
      ...MAIL_RECORDS.map((record) => ({ ...record, name: domain })),
      { type: 'TXT', name: `_dmarc.${domain}`, value: 'v=DMARC1; p=none;' },
    ];
  }

  async status(domain: string): Promise<DomainStatus | null> {
    domain = normalizeDomain(domain);
    if (this.sharedDomains.includes(domain))
      return { domain, state: 'live', records: [], shared: true, ownerId: null };
    const row = await this.db.query.cloudflareMailDomain.findFirst({
      where: eq(cloudflareMailDomain.domain, domain),
    });
    if (!row) return null;
    return {
      domain,
      state: row.state,
      records: row.state === 'live' ? [] : this.requiredRecords(domain),
      shared: false,
      ownerId: row.userId,
      since: row.updatedAt,
    };
  }

  async start(domain: string, userId: string): Promise<DomainStatus> {
    domain = normalizeDomain(domain);
    const existing = await this.status(domain);
    if (existing?.state === 'live' || existing?.ownerId === userId) return existing;
    await claimPending(this.db, domain, userId);
    return (await this.status(domain))!;
  }
}

/**
 * The mail records Cloudflare adds when we turn on mail for a domain (connect-webhook.ts), relative
 * to it ("@" is the domain itself). Sent to connect as `reserved`: it holds a domain whose own MX,
 * SPF or DMARC would clash, before the nameserver switch, and never adds these itself. MX
 * priorities are left out: Email Routing picks its own per zone.
 */
const RESERVED_RECORDS = [
  ...MAIL_RECORDS.map(({ type, name, value }) => ({ type, name, content: value })),
  // The DMARC Email Sending added in our live zones (2026-12-15); not documented as fixed. If it
  // changes, connect holds returning customers instead of letting a second DMARC through.
  { type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=reject;' },
];

/**
 * Setup through the connect service: its pages take the customer from "Add a domain" to their
 * nameservers pointing at our Cloudflare account, then it posts `domain.live` (connect-webhook.ts),
 * which records the domain for its owner, turns on mail and opens their first mailbox.
 */
export class ConnectDomainSetup extends ManualDomainSetup {
  async begin(user: { id: string; email: string; name?: string }, consent?: MailSwitchConsent) {
    const response = await fetch(`${this.env.CONNECT_URL}/v1/sessions`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${this.env.CONNECT_API_KEY}`,
        'content-type': 'application/json',
      },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // No domain: the customer starts on connect's first screen and types it there.
      body: JSON.stringify({
        // The webhook opens the mailbox before connect says done, so the inbox already has it.
        returnUrl: `${this.env.VITE_PUBLIC_APP_URL}/mail/inbox`,
        reference: user.id,
        reserved: RESERVED_RECORDS,
        ownerEmail: user.email,
        businessName: user.name || undefined,
        switchMail: consent?.switchMail,
      }),
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      throw new Error(`connect: HTTP ${response.status}, codes ${codesText(body)}`);
    }
    const session = z
      .object({ url: z.string().url() })
      .safeParse(await response.json().catch(() => null));
    if (!session.success) throw new Error('connect: unexpected session reply');
    return { setupUrl: session.data.url };
  }
}

/** Hosted setup's origin when connect is configured with a valid URL, else null. */
export const connectOrigin = (env: DomainSetupEnv) =>
  env.CONNECT_URL && env.CONNECT_API_KEY && URL.canParse(env.CONNECT_URL)
    ? new URL(env.CONNECT_URL).origin
    : null;

/** The domain setup provider config picks. New providers register here. */
const setupClass = (env: DomainSetupEnv) =>
  connectOrigin(env) ? ConnectDomainSetup : ManualDomainSetup;

export const domainSetup = (db: DB, env: DomainSetupEnv): DomainSetupProvider =>
  new (setupClass(env))(db, env, domainList(env.CLOUDFLARE_MAIL_SHARED_DOMAINS));

/** Whether this deployment's setup can take a domain's mail from another server, once confirmed. */
export const switchesMail = (env: DomainSetupEnv) => setupClass(env).switchesMail;
