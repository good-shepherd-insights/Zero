/**
 * POST /inbound/cloudflare: the connect service reports a customer domain live (its zone is
 * now in our Cloudflare account). The provider of the mail type the setup was started for
 * finishes it (MailProvider.domainConnect); for business mail that turns on Email Routing to this
 * worker and Email Sending for the domain, marks it live, and opens the owner's first mailbox on
 * it. A non-2xx reply makes connect retry; each step picks up where a failed attempt stopped.
 */
import {
  connectSession,
  hostedMailbox,
  cloudflareMailDomain,
  user,
  userSettings,
} from '../../db/schema';
import { activatePendingMailbox, openMailbox, removePendingMailboxes } from './open-mailbox';
import { claimPending, cloudflareApi, normalizeDomain } from './domains';
import { verifyWebhookSignature } from '../webhook-signature';
import { localPartOf, userSettingsSchema } from '../schemas';
import type { MailProvider } from '../mail-providers/types';
import { MailboxTakenError, pendingOn } from './mailboxes';
import { and, eq, ne, or } from 'drizzle-orm';
import { SUBSCRIBED_EVENTS } from './events';
import { MAIL_TYPES } from '../mail-types';
import { parseJson } from '../parse-json';
import type { ZeroEnv } from '../../env';
import { logError } from '../log-error';
import { attachDomain } from '../teams';
import type { DB } from '../../db';
import { z } from 'zod';

/** Cloudflare list page size (honoured up to at least 50 by the subscriptions endpoint). */
const PAGE_SIZE = 50;

const connectEvent = z.object({
  type: z.enum(['domain.live', 'domain.stalled', 'domain.expired']),
  /** `reference` is the owning user's id (see ConnectDomainSetup). */
  session: z.object({
    id: z.string(),
    domain: z.string(),
    reference: z.string().optional(),
    zone: z.object({ host: z.string(), id: z.string() }).optional(),
    /** Set when the owner kept the domain's own mail: ours goes on this subdomain (mail.example.com). */
    mailDomain: z.string().optional(),
  }),
});

/** A live domain's session, as connect posts it. */
export type ConnectLive = z.infer<typeof connectEvent>['session'];

/** What a provider's `domain.live` handler runs with. */
export type ConnectRun = {
  env: ZeroEnv;
  withDb: <T>(run: (db: DB) => Promise<T>) => Promise<T>;
  later?: (work: Promise<unknown>) => void;
  /** The mail provider registry's lookup. */
  findProvider: (id: string) => MailProvider | undefined;
};

/**
 * Where connect placed the product's mail: a subdomain of the connected domain (`mailDomain`,
 * when the owner kept the domain's own mail), or the domain. Null for a subdomain of anything else.
 */
export const mailDomainOf = (session: ConnectLive) => {
  const connected = normalizeDomain(session.domain);
  const domain = normalizeDomain(session.mailDomain ?? connected);
  const subdomain = domain !== connected;
  if (subdomain && !domain.endsWith(`.${connected}`)) return null;
  return { connected, domain, subdomain };
};

/**
 * Email Routing (catch-all to this worker; on a `subdomain`, rules per address instead), Email
 * Sending, and the domain's bounce and complaint events to the sending-events queue (events.ts)
 * for a customer zone. Each step checks first, so
 * a retry after a partial run finishes the rest.
 */
export const enableHostedMail = async (
  env: ZeroEnv,
  zoneId: string,
  domain: string,
  subdomain = false,
) => {
  const token = env.CLOUDFLARE_MAIL_ROUTING_TOKEN;
  const worker = env.CLOUDFLARE_MAIL_WORKER;
  const queueName = env.CLOUDFLARE_SENDING_EVENTS_QUEUE;
  const eventsToken = env.CLOUDFLARE_SENDING_EVENTS_TOKEN;
  if (!token || !worker || !queueName || !eventsToken)
    throw new Error(
      'Mail routing is not configured (CLOUDFLARE_MAIL_ROUTING_TOKEN, CLOUDFLARE_MAIL_WORKER, CLOUDFLARE_SENDING_EVENTS_QUEUE, CLOUDFLARE_SENDING_EVENTS_TOKEN)',
    );
  // connect gives up on the webhook after 10 s and retries; the whole run doesn't outlive that.
  const signal = AbortSignal.timeout(8_000);
  const callWith =
    (bearer: string) =>
    <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) =>
      cloudflareApi(bearer, path, schema, { ...init, signal });
  const call = callWith(token);
  // Queues and event subscriptions use their own token, so the routing token stays zone-scoped.
  const events = callWith(eventsToken);
  const zone = `/zones/${zoneId}/email`;
  const api = <T>(path: string, schema: z.ZodType<T>, init?: RequestInit) =>
    call(`${zone}${path}`, schema, init);
  // Adds and locks the MX and SPF records. On a subdomain only its own, with `name`, and the apex's
  // mail stays as it is; a repeat is accepted (checked on a test zone, 2026-12-21). Catch-all is
  // apex-only, so a subdomain's addresses each get a rule (ManualDomainSetup.registerAddress).
  if (subdomain)
    await api('/routing/dns', z.unknown(), {
      method: 'POST',
      body: JSON.stringify({ name: domain }),
    });
  else {
    const routing = await api('/routing', z.object({ enabled: z.boolean() }));
    // No `name` for the apex: Cloudflare refuses it with error 2007.
    if (!routing.enabled) await api('/routing/dns', z.unknown(), { method: 'POST', body: '{}' });
    const catchAll = await api(
      '/routing/rules/catch_all',
      z.object({
        enabled: z.boolean(),
        actions: z.array(z.object({ type: z.string(), value: z.array(z.string()).optional() })),
      }),
    );
    const routed =
      catchAll.enabled &&
      catchAll.actions.some((a) => a.type === 'worker' && a.value?.includes(worker));
    if (!routed)
      await api('/routing/rules/catch_all', z.unknown(), {
        method: 'PUT',
        body: JSON.stringify({
          enabled: true,
          matchers: [{ type: 'all' }],
          actions: [{ type: 'worker', value: [worker] }],
        }),
      });
  }
  const sending = await api('/sending/subdomains', z.array(z.object({ name: z.string() })));
  if (!sending.some((s) => s.name === domain))
    await api('/sending/subdomains', z.unknown(), {
      method: 'POST',
      body: JSON.stringify({ name: domain }),
    });
  const { account } = await call(
    `/zones/${zoneId}`,
    z.object({ account: z.object({ id: z.string() }) }),
  );
  const accountPath = `/accounts/${account.id}`;
  const [queue] = await events(
    `${accountPath}/queues?name=${encodeURIComponent(queueName)}`,
    z.array(z.object({ queue_id: z.string(), queue_name: z.string() })),
  ).then((queues) => queues.filter((q) => q.queue_name === queueName));
  if (!queue) throw new Error(`Sending-events queue ${queueName} not found`);
  // Cloudflare allows one subscription per sending domain, so a domain's existing one (disabled,
  // or pointed elsewhere) is corrected in place.
  const subscriptions = `${accountPath}/event_subscriptions/subscriptions`;
  const subscription = z.object({
    id: z.string(),
    enabled: z.boolean(),
    source: z.object({ type: z.string(), domain: z.string().optional() }),
    destination: z.object({ queue_id: z.string().optional() }),
    events: z.array(z.string()),
  });
  let found: z.infer<typeof subscription> | undefined;
  for (let page = 1; !found; page++) {
    const listed = await events(
      `${subscriptions}?per_page=${PAGE_SIZE}&page=${page}`,
      z.array(subscription),
    );
    found = listed.find((s) => s.source.type === 'email.sending' && s.source.domain === domain);
    if (listed.length < PAGE_SIZE) break;
  }
  const existing = found;
  const wanted = {
    enabled: true,
    destination: { type: 'queues.queue', queue_id: queue.queue_id },
    events: SUBSCRIBED_EVENTS,
  };
  if (!existing) {
    await events(subscriptions, z.unknown(), {
      method: 'POST',
      body: JSON.stringify({
        name: `${queueName} ${domain}`,
        source: { type: 'email.sending', zone_id: zoneId, domain },
        ...wanted,
      }),
    });
    return;
  }
  const current =
    existing.enabled &&
    existing.destination.queue_id === queue.queue_id &&
    SUBSCRIBED_EVENTS.every((e) => existing.events.includes(e));
  if (!current)
    await events(`${subscriptions}/${existing.id}`, z.unknown(), {
      method: 'PATCH',
      body: JSON.stringify(wanted),
    });
};

/**
 * Checks connect's signature, then hands `domain.live` to the provider of the mail type its
 * session was started for (MAIL_TYPES, by `connect_session`). A session saved with no type,
 * started before types were saved, is business mail: `fallback`.
 */
export const connectWebhook = async (
  request: Request,
  run: ConnectRun,
  fallback: (session: ConnectLive, run: ConnectRun) => Promise<Response>,
) => {
  const secret = run.env.CONNECT_WEBHOOK_SECRET;
  const body = await request.text();
  if (
    !secret ||
    !(await verifyWebhookSignature(secret, request.headers.get('connect-signature'), body))
  )
    return new Response('Unauthorized', { status: 401 });
  const event = parseJson(connectEvent, body);
  if (!event) return new Response('Bad event', { status: 400 });
  if (event.type !== 'domain.live') return new Response(null, { status: 204 });
  const saved = await run.withDb((db) =>
    db.query.connectSession.findFirst({ where: eq(connectSession.id, event.session.id) }),
  );
  if (!saved) return fallback(event.session, run);
  const type = MAIL_TYPES.find((t) => t.id === saved.mailType);
  const live = type && run.findProvider(type.provider)?.domainConnect?.live;
  if (!live) return new Response('No setup for this mail type', { status: 422 });
  return live(event.session, run);
};

/**
 * Business mail's `domain.live`: Email Routing and Sending on the domain (enableHostedMail), the
 * domain recorded live for its owner and their business, and their first mailbox opened on it.
 */
export const cloudflareDomainLive = async (
  session: ConnectLive,
  { env, withDb, later }: ConnectRun,
) => {
  // Mail goes where connect placed our records: a subdomain of the connected domain, or the domain.
  const placed = mailDomainOf(session);
  if (!placed) return new Response('Bad event', { status: 400 });
  const { connected, domain, subdomain } = placed;
  // The session's reference is the user who started it. Sessions from before that used the
  // domain itself, which proves no owner, so they are ignored.
  const owner = session.reference;
  if (!owner || owner === connected) return new Response(null, { status: 204 });
  // connect hands over a domain only once its zone is in our account: that is the proof, so a
  // pending claim someone else started here goes to connect's owner. A live one stays put.
  const row = await withDb(async (db) => {
    await claimPending(db, domain, owner);
    return db.query.cloudflareMailDomain.findFirst({
      where: eq(cloudflareMailDomain.domain, domain),
    });
  });
  if (!row || row.userId !== owner) {
    console.warn('[cloudflare-mail] domain belongs to another account');
    return new Response(null, { status: 204 });
  }
  const zone = session.zone;
  if (zone?.host !== 'cloudflare') return new Response('Unsupported DNS host', { status: 422 });
  // Also for a live domain: a repeat delivery finishes any step added since it went live.
  try {
    await enableHostedMail(env, zone.id, domain, subdomain);
  } catch (error) {
    logError('cloudflare-mail enabling hosted mail', error, undefined, { id: zone.id });
    return new Response('Setup failed', { status: 502 });
  }
  // The owner is set in the same write, and only on a row still pending or already theirs: a domain
  // that went live elsewhere while setup ran is not handed to anyone here. One already live may be on
  // a new zone, e.g. when it was let go of and connected again.
  const [recorded] = await withDb((db) =>
    db
      .update(cloudflareMailDomain)
      .set({
        userId: owner,
        state: 'live',
        details: { zoneId: zone.id, ...(subdomain && { subdomain: true }) },
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(cloudflareMailDomain.domain, domain),
          or(ne(cloudflareMailDomain.state, 'live'), eq(cloudflareMailDomain.userId, owner)),
        ),
      )
      .returning({ updated: cloudflareMailDomain.domain }),
  );
  if (!recorded) {
    console.warn('[cloudflare-mail] domain went live for another account');
    return new Response(null, { status: 204 });
  }
  // Mail is on the subdomain, so the owner's claim on the domain itself is done; left pending, it
  // keeps "Waiting for domain" up (getting-started/domain-wait.tsx). Only a pending claim of theirs.
  if (subdomain)
    await withDb((db) =>
      db
        .delete(cloudflareMailDomain)
        .where(
          and(
            eq(cloudflareMailDomain.domain, connected),
            eq(cloudflareMailDomain.userId, owner),
            eq(cloudflareMailDomain.state, 'pending'),
          ),
        ),
    );
  // The domain joins the business its owner runs (lib/teams).
  try {
    await withDb((db) => attachDomain(db, { domain, userId: owner, mailProvider: 'cloudflare' }));
  } catch (error) {
    logError('cloudflare-mail attaching the domain to a business', error, undefined, {
      id: zone.id,
    });
    return new Response('Business failed', { status: 502 });
  }
  // The owner lands in the inbox, so the first mailbox on the domain is opened here.
  try {
    // Pending mailboxes of anyone but the proven owner lapse; the owner's own is turned on below.
    const others = await withDb((db) => pendingOn(db, domain, owner, false));
    await removePendingMailboxes(
      withDb,
      others.map(({ id }) => id),
    );
    const account = await withDb(async (db) => ({
      user: await db.query.user.findFirst({ where: eq(user.id, owner) }),
      has: await db.query.hostedMailbox.findFirst({
        where: eq(hostedMailbox.domain, domain),
      }),
      settings: await db.query.userSettings.findFirst({ where: eq(userSettings.userId, owner) }),
    }));
    // The address picked during sign-up, when it was picked for this domain.
    const picked = userSettingsSchema.shape.onboarding.safeParse(
      (account.settings?.settings as { onboarding?: unknown } | undefined)?.onboarding,
    ).data;
    // Picked for the domain they connected; on a mail subdomain the address keeps its name.
    const chosen = picked?.domain === connected ? picked : undefined;
    // Sign-up opened it before the domain was live: it gets its route and welcome now.
    if (account.has?.status === 'pending')
      await activatePendingMailbox(
        withDb,
        env,
        {
          connectionId: account.has.connectionId,
          address: account.has.address,
          name: chosen?.displayName || account.user?.name,
        },
        later,
      );
    else if (account.user && !account.has) {
      const opened = await openMailbox(withDb, env, {
        userId: account.user.id,
        address: `${chosen?.localPart ?? localPartOf(account.user.email)}@${domain}`,
        domain,
        name: chosen?.displayName || account.user.name,
        // connect waits 10 s for this reply; the welcome and first sync finish after it.
        later,
      });
      // Not the domain entered at sign-up: that one's pending mailbox is stale, and this one,
      // which works, becomes the default.
      const signUp = picked?.domain;
      const stale =
        signUp && signUp !== domain ? await withDb((db) => pendingOn(db, signUp, owner, true)) : [];
      if (stale.length) {
        await removePendingMailboxes(
          withDb,
          stale.map(({ id }) => id),
        );
        await withDb((db) =>
          db.update(user).set({ defaultConnectionId: opened.id }).where(eq(user.id, owner)),
        );
      }
    }
  } catch (error) {
    if (!(error instanceof MailboxTakenError)) {
      logError('cloudflare-mail opening the first mailbox', error, undefined, { id: zone.id });
      return new Response('Mailbox failed', { status: 502 });
    }
  }
  return new Response(null, { status: 204 });
};

export { localPartOf } from '../schemas';
