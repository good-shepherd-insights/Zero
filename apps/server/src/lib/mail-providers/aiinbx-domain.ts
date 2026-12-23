/**
 * Outreach mail on a domain the customer brought through connect (`domainConnect.live`): the
 * domain added to the business's AI Inbx space, AI Inbx's records written into the zone (now in
 * our Cloudflare account), verified, then the owner's first outreach mailbox opened on it.
 * connect retries a non-2xx reply for a week, so each step is safe to repeat.
 */
import {
  mailDomainOf,
  type ConnectLive,
  type ConnectRun,
} from '../cloudflare-mail/connect-webhook';
import { cloudflareApi, type ConnectRecord } from '../cloudflare-mail/domains';
import { openHostedMailbox } from '../cloudflare-mail/open-mailbox';
import { MailboxTakenError } from '../cloudflare-mail/mailboxes';
import { aiInbxApi, aiInbxSpace } from '../driver/aiinbx';
import { attachDomain, memberBusiness } from '../teams';
import { hostedMailbox, user } from '../../db/schema';
import { localPartOf } from '../schemas';
import { logError } from '../log-error';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

declare module './types' {
  interface ProviderEnv {
    /** Cloudflare token with DNS Write on the zones connect hands us, for AI Inbx's records. */
    CLOUDFLARE_DNS_TOKEN?: string;
  }
}

/** MX priority where AI Inbx gives none (UNVERIFIED, as below). */
const MX_PRIORITY = 10;

/**
 * What connect holds clashes against before handing the domain over. Names from AI Inbx's
 * domain guide (docs.aiinbx.com/guides/domains); its values are only given per domain by
 * POST /domains, so these contents are UNVERIFIED placeholders until a real reply is seen.
 */
export const AIINBX_RESERVED: ConnectRecord[] = [
  { type: 'TXT', name: 'aibx._domainkey', content: 'v=DKIM1' },
  { type: 'MX', name: '@', content: 'inbound.aiinbx.com', priority: MX_PRIORITY },
  { type: 'MX', name: 'bounces', content: 'bounces.aiinbx.com', priority: MX_PRIORITY },
  { type: 'TXT', name: 'bounces', content: 'v=spf1 include:aiinbx.com ~all' },
  { type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=none;' },
];

type AiInbxRecord = { type: 'MX' | 'TXT' | 'CNAME'; name: string; value: string };
type AiInbxDomain = {
  id: string;
  name: string;
  verified_at: string | null;
  records: AiInbxRecord[];
};

/**
 * An AI Inbx record as a Cloudflare DNS record on `domain`.
 * shortcut: whether AI Inbx names are relative or full, and MX values "priority host", is
 * UNVERIFIED; both forms are taken. Recheck against the first real POST /domains reply.
 */
export const zoneRecord = ({ type, name, value }: AiInbxRecord, domain: string) => {
  const full =
    name === '@' || name === domain
      ? domain
      : name.endsWith(`.${domain}`)
        ? name
        : `${name}.${domain}`;
  const mx = type === 'MX' ? /^(\d+)\s+(\S+)$/.exec(value) : null;
  return mx
    ? { type, name: full, content: mx[2]!, priority: Number(mx[1]) }
    : { type, name: full, content: value, ...(type === 'MX' && { priority: MX_PRIORITY }) };
};

const dnsList = z.array(z.object({ content: z.string() }));

/**
 * The domain in the space: found by name, else added.
 * shortcut: reads the first page only; a space past one page of domains needs the cursor.
 */
const spaceDomain = async (apiKey: string, space: string, domain: string) => {
  const page = await aiInbxApi<{ data: AiInbxDomain[] }>(
    apiKey,
    `/domains?space=${encodeURIComponent(space)}`,
    {},
  );
  return (
    page.data.find((d) => d.name === domain) ??
    aiInbxApi<AiInbxDomain>(apiKey, '/domains', {
      method: 'POST',
      body: JSON.stringify({ name: domain, space_id: space }),
    })
  );
};

export const aiInbxDomainLive = async (session: ConnectLive, { env, withDb }: ConnectRun) => {
  const apiKey = env.AIINBX_API_KEY;
  const dnsToken = env.CLOUDFLARE_DNS_TOKEN;
  if (!apiKey || !dnsToken) return new Response('AI Inbx is not configured', { status: 503 });
  const placed = mailDomainOf(session);
  if (!placed) return new Response('Bad event', { status: 400 });
  const { domain } = placed;
  const owner = session.reference;
  if (!owner) return new Response(null, { status: 204 });
  const zone = session.zone;
  if (zone?.host !== 'cloudflare') return new Response('Unsupported DNS host', { status: 422 });
  let owned;
  try {
    owned = await withDb(async (db) => {
      const account = await db.query.user.findFirst({ where: eq(user.id, owner) });
      if (!account) return undefined;
      // The domain joins the business its owner runs; one already another's stays theirs.
      await attachDomain(db, { domain, userId: owner, mailProvider: 'aiinbx' });
      const [business] = await memberBusiness(db, { userId: owner, email: `@${domain}` });
      return business && { account, business };
    });
  } catch (error) {
    logError('aiinbx attaching the domain to a business', error, undefined, { id: zone.id });
    return new Response('Business failed', { status: 502 });
  }
  if (!owned) return new Response(null, { status: 204 });
  try {
    const space = await aiInbxSpace(apiKey, owned.business.id);
    const added = await spaceDomain(apiKey, space, domain);
    for (const record of added.records.map((r) => zoneRecord(r, domain))) {
      const path = `/zones/${zone.id}/dns_records`;
      const present = await cloudflareApi(
        dnsToken,
        `${path}?type=${record.type}&name=${encodeURIComponent(record.name)}`,
        dnsList,
      );
      if (present.some((r) => r.content === record.content)) continue;
      await cloudflareApi(dnsToken, path, z.unknown(), {
        method: 'POST',
        body: JSON.stringify({ ...record, ttl: 1 }),
      });
    }
    const checked = await aiInbxApi<AiInbxDomain>(apiKey, `/domains/${added.id}/verify`, {
      method: 'POST',
    });
    // DKIM not seen yet: connect asks again on its next check.
    if (!checked.verified_at) return new Response('Waiting for DNS', { status: 503 });
  } catch (error) {
    logError('aiinbx connecting a domain', error, undefined, { id: zone.id });
    return new Response('Setup failed', { status: 502 });
  }
  // The owner lands in the inbox, so the first mailbox on the domain is opened here.
  try {
    const has = await withDb((db) =>
      db.query.hostedMailbox.findFirst({ where: eq(hostedMailbox.domain, domain) }),
    );
    if (!has)
      await openHostedMailbox(withDb, env, {
        userId: owner,
        address: `${localPartOf(owned.account.email)}@${domain}`,
        domain,
        name: owned.account.name,
        providerId: 'aiinbx',
        // Outreach mailboxes are for sending; a product greeting would only clutter them.
        welcome: false,
      });
  } catch (error) {
    // Taken: an earlier delivery opened it.
    if (!(error instanceof MailboxTakenError)) {
      logError('aiinbx opening the first mailbox', error, undefined, { id: zone.id });
      return new Response('Mailbox failed', { status: 502 });
    }
  }
  return new Response(null, { status: 204 });
};
