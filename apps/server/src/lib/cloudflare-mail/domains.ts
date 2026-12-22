/**
 * Domain setup behind a small interface, so a standalone domain-connect service can replace
 * the built-in one without touching mail code. Signup only ever calls `start` and `status`;
 * a provider reports "domain is live" by returning `state: 'live'` (and persisting it).
 */
import {
  cloudflareMailDomain,
  connection,
  connectSession,
  hostedAddress,
  hostedMailbox,
  organizationDomain,
} from '../../db/schema';
import { and, desc, eq, inArray, isNull, like, ne, notExists, or, sql } from 'drizzle-orm';
import type { ZeroEnv } from '../../env';
import type { DB } from '../../db';
import { brand } from '../brand';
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

/** Whether an address has a routing rule of its own, and the customer's zone it is in. */
export const addressRuleSchema = z.object({ needed: z.boolean(), zoneId: z.string().optional() });
export type AddressRule = z.infer<typeof addressRuleSchema>;

export interface DomainSetupProvider {
  start(domain: string, userId: string): Promise<DomainStatus>;
  status(domain: string): Promise<DomainStatus | null>;
  /** Makes inbound mail for a new address on a live domain reach the mail worker. */
  registerAddress(address: string): Promise<void>;
  /** What unregisterAddress needs, read before the mailbox and maybe its domain's record go. */
  addressRule(address: string): Promise<AddressRule>;
  /** Undoes registerAddress once the address's mailbox is gone; idempotent. */
  unregisterAddress(address: string, rule: AddressRule): Promise<void>;
  /**
   * Hosted setup that starts before the customer names a domain: the page it returns asks for
   * it, and the provider reports the domain (owned by `userId`) once it is live.
   */
  begin?(
    user: { id: string; email: string; name?: string },
    /** The mail type the domain is for, and the records its provider will add (`reserved`). */
    purpose: { mailType: string; reserved: ConnectRecord[] },
  ): Promise<{ setupUrl: string }>;
  /**
   * The user's latest hosted setup while it still has a domain to wait for: being connected, or
   * live with no mailbox on it yet (its provider still finishing). Null otherwise.
   */
  pending?(userId: string): Promise<{ domain: string; since: Date } | null>;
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
  // The path without its query: a lookup's query names the customer's domain, and this is logged.
  const route = path.split('?')[0];
  if (!response.ok || !ok.success)
    throw new Error(`Cloudflare API ${route} failed: codes ${codesText(body)}`);
  const result = schema.safeParse(ok.data.result);
  if (!result.success) throw new Error(`Cloudflare API ${route}: unexpected result`);
  return result.data;
};

/**
 * Email Routing has no subdomain catch-all, so each address on a shared (sub)domain gets a
 * literal rule to the mail worker. Customer domains are whole zones and use a catch-all,
 * set by whichever provider onboards them.
 */
const mailZone = async (env: DomainSetupEnv, domain: string) => {
  const token = env.CLOUDFLARE_MAIL_ROUTING_TOKEN;
  const worker = env.CLOUDFLARE_MAIL_WORKER;
  if (!token || !worker)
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
  return { token, worker, zoneId };
};

const rulesOf = (zoneId: string) => `/zones/${zoneId}/email/routing/rules`;

const addRoutingRule = async (env: DomainSetupEnv, domain: string, address: string) => {
  const { token, worker, zoneId } = await mailZone(env, domain);
  if (!zoneId) throw new Error('No Cloudflare zone found for the mail domain');
  await cloudflareApi(token, rulesOf(zoneId), z.unknown(), {
    method: 'POST',
    body: JSON.stringify({
      name: `mailbox ${address}`,
      enabled: true,
      matchers: [{ type: 'literal', field: 'to', value: address }],
      actions: [{ type: 'worker', value: [worker] }],
    }),
  });
};

/** Cloudflare's largest rules page. */
const RULES_PAGE = 50;

/**
 * Deletes every rule for `address`, repeats a timed-out add left included: rules count toward
 * Cloudflare's 200 per domain. None left counts as done, and so does a zone that is gone or was
 * replaced by another than `inZone`: its rules went with it. Nothing is deleted once `taken` says
 * a new mailbox holds the address: its rule looks the same.
 */
const removeRoutingRules = async (
  env: DomainSetupEnv,
  domain: string,
  address: string,
  inZone: string | undefined,
  taken: () => Promise<boolean>,
) => {
  const { token, zoneId } = await mailZone(env, domain);
  // Gone, or the token lost sight of it: the two look the same, so it is left in the logs.
  if (!zoneId) console.warn('[domains] no zone found to clean up', { inZone });
  if (!zoneId || (inZone && zoneId !== inZone)) return;
  const rules = rulesOf(zoneId);
  const rule = z.object({
    id: z.string(),
    matchers: z.array(
      z.object({ type: z.string(), field: z.string().optional(), value: z.string().optional() }),
    ),
  });
  // All pages first: deleting while paging would shift later rules past the next page.
  const ids: string[] = [];
  for (let page = 1; ; page++) {
    const listed = await cloudflareApi(
      token,
      `${rules}?per_page=${RULES_PAGE}&page=${page}`,
      z.array(rule),
    );
    for (const { id, matchers } of listed)
      if (matchers.some((m) => m.type === 'literal' && m.field === 'to' && m.value === address))
        ids.push(id);
    if (listed.length < RULES_PAGE) break;
  }
  // shortcut: a mailbox opened between this check and the deletes loses its rule; a lock per
  // address would close it, if addresses on shared domains turn over that fast.
  if (await taken()) return;
  for (const id of ids)
    await cloudflareApi(token, `${rules}/${id}`, z.unknown(), { method: 'DELETE' });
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

/** The first mail server the domain uses that is not Email Routing, or null. */
export const otherMailHost = (hosts: string[]) =>
  hosts.find(
    (host) => !MAIL_RECORDS.some((record) => record.type === 'MX' && record.value === host),
  ) ?? null;

export const normalizeDomain = (domain: string) => domain.trim().toLowerCase().replace(/\.$/, '');

const domainOf = (address: string) => normalizeDomain(address.split('@')[1] ?? '');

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

/** Of the setup records, those of a domain no business has. */
const noBusiness = (db: Pick<DB, 'select'>) =>
  notExists(
    db
      .select({ domain: organizationDomain.domain })
      .from(organizationDomain)
      .where(eq(organizationDomain.domain, cloudflareMailDomain.domain)),
  );

/**
 * Deletes the setup records a departing user leaves behind: of `domains`, which their business let
 * go of with them, and of the ones only they had. One someone else still has a mailbox on stays.
 * The extra addresses on `domains` go too: held, they would stand in the way of the next owner.
 */
export const dropSetups = async (
  db: Pick<DB, 'delete' | 'select'>,
  { userId, domains }: { userId: string; domains: string[] },
) => {
  await db
    .delete(hostedAddress)
    .where(inArray(sql`split_part(${hostedAddress.address}, '@', 2)`, domains));
  await db.delete(cloudflareMailDomain).where(
    and(
      or(eq(cloudflareMailDomain.userId, userId), inArray(cloudflareMailDomain.domain, domains)),
      noBusiness(db),
      notExists(
        db
          .select({ id: connection.id })
          .from(hostedMailbox)
          .innerJoin(connection, eq(connection.id, hostedMailbox.connectionId))
          .where(
            and(
              eq(hostedMailbox.domain, cloudflareMailDomain.domain),
              ne(connection.userId, userId),
            ),
          ),
      ),
    ),
  );
};

/**
 * Gives `userId` the pending claim on `domain`, taking over anyone else's: a pending claim proves
 * nothing, so it never locks the real owner out. A live domain is never touched, unless whoever
 * connected it is gone and no business has it. Going live needs proof (connect's zone, or an
 * operator), and whoever marks a row live must set its userId in the same write.
 */
export const claimPending = (db: Pick<DB, 'insert' | 'select'>, domain: string, userId: string) => {
  const now = new Date();
  return db
    .insert(cloudflareMailDomain)
    .values({ domain, userId, state: 'pending', createdAt: now, updatedAt: now })
    .onConflictDoUpdate({
      target: cloudflareMailDomain.domain,
      set: { userId, updatedAt: now },
      setWhere: or(
        ne(cloudflareMailDomain.state, 'live'),
        and(isNull(cloudflareMailDomain.userId), noBusiness(db)),
      ),
    });
};

/**
 * Manual setup: shared domains (operator-provisioned, from config) are live; a customer domain
 * is recorded as pending with the records it needs, and an operator (or a later provider)
 * marks it live after onboarding it to Email Routing and Email Sending.
 */
export class ManualDomainSetup implements DomainSetupProvider {
  constructor(
    protected db: DB,
    protected env: DomainSetupEnv,
    private sharedDomains: string[],
  ) {}

  async registerAddress(address: string) {
    if ((await this.addressRule(address)).needed)
      await addRoutingRule(this.env, domainOf(address), address);
  }

  async unregisterAddress(address: string, { needed, zoneId }: AddressRule) {
    if (!needed) return;
    const holds = eq(hostedMailbox.address, address.toLowerCase());
    await removeRoutingRules(
      this.env,
      domainOf(address),
      address.toLowerCase(),
      zoneId,
      // In a transaction, as withFreshDb's: a cached answer could miss a new mailbox.
      () =>
        this.db.transaction(async (tx) =>
          Boolean(await tx.query.hostedMailbox.findFirst({ where: holds })),
        ),
    );
  }

  /**
   * Customer zones route everything with a catch-all, which exists only at a zone's apex: shared
   * domains and a customer's mail subdomain (connect-webhook.ts) need a rule per address.
   */
  async addressRule(address: string): Promise<AddressRule> {
    const domain = domainOf(address);
    if (this.sharedDomains.includes(domain)) return { needed: true };
    const row = await this.db.query.cloudflareMailDomain.findFirst({
      where: eq(cloudflareMailDomain.domain, domain),
    });
    const placed = z
      .object({ subdomain: z.literal(true), zoneId: z.string().optional() })
      .safeParse(row?.details).data;
    return placed ? { needed: true, zoneId: placed.zoneId } : { needed: false };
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
/** A record as connect takes it: name relative to the domain ("@" is the domain). */
export type ConnectRecord = { type: string; name: string; content: string; priority?: number };

export const RESERVED_RECORDS: ConnectRecord[] = [
  ...MAIL_RECORDS.map(({ type, name, value }) => ({ type, name, content: value })),
  // The DMARC Email Sending added in our live zones (2026-12-15); not documented as fixed. If it
  // changes, connect holds returning customers instead of letting a second DMARC through.
  { type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=reject;' },
];

/** The brand name as connect shows it, or nothing when connect would refuse the whole session
 * for it (connect's src/index.ts: one trimmed-nonempty line of up to 100 UTF-16 units, no control,
 * format or separator characters); connect then shows our registered name. */
export const connectProductName = (name: string) =>
  name.trim() && name.length <= 100 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(name) ? name : undefined;

/**
 * Setup through the connect service: its pages take the customer from "Add a domain" to their
 * nameservers pointing at our Cloudflare account, then it posts `domain.live` (connect-webhook.ts),
 * which records the domain for its owner, turns on mail and opens their first mailbox.
 */
export class ConnectDomainSetup extends ManualDomainSetup {
  async begin(
    user: { id: string; email: string; name?: string },
    { mailType, reserved }: { mailType: string; reserved: ConnectRecord[] },
  ) {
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
        reserved,
        ownerEmail: user.email,
        businessName: user.name || undefined,
        productName: connectProductName(brand.name),
      }),
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      throw new Error(`connect: HTTP ${response.status}, codes ${codesText(body)}`);
    }
    const session = z
      .object({ id: z.string(), url: z.string().url() })
      .safeParse(await response.json().catch(() => null));
    if (!session.success) throw new Error('connect: unexpected session reply');
    // Its `domain.live` goes to this mail type's provider (connect-webhook.ts).
    await this.db.insert(connectSession).values({
      id: session.data.id,
      userId: user.id,
      mailType,
      createdAt: new Date(),
    });
    return { setupUrl: session.data.url };
  }

  async pending(userId: string) {
    const [latest] = await this.db
      .select()
      .from(connectSession)
      .where(eq(connectSession.userId, userId))
      .orderBy(desc(connectSession.createdAt))
      .limit(1);
    if (!latest) return null;
    // connect owns the session's domain and progress.
    const response = await fetch(`${this.env.CONNECT_URL}/v1/sessions/${latest.id}`, {
      headers: { authorization: `Bearer ${this.env.CONNECT_API_KEY}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // connect deletes a session 30 days after it ends: nothing left to wait for.
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`connect: HTTP ${response.status}`);
    const session = z
      .object({ domain: z.string().nullish(), status: z.string() })
      .safeParse(await response.json().catch(() => null));
    if (!session.success) throw new Error('connect: unexpected session reply');
    const { domain, status } = session.data;
    if (!domain || status === 'needs_domain' || status === 'expired') return null;
    const name = normalizeDomain(domain);
    if (status === 'live') {
      // On the domain, or the mail subdomain connect placed it on.
      const opened = await this.db.query.hostedMailbox.findFirst({
        where: or(eq(hostedMailbox.domain, name), like(hostedMailbox.domain, `%.${name}`)),
      });
      if (opened) return null;
    }
    return { domain: name, since: latest.createdAt };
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
