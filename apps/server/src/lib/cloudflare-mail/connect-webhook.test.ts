import {
  cloudflareDomainLive,
  connectWebhook,
  enableHostedMail,
  localPartOf,
} from './connect-webhook';
import { activatePendingMailbox, openMailbox, removePendingMailboxes } from './open-mailbox';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { ZeroEnv } from '../../env';
import { pendingOn } from './mailboxes';
import { attachDomain } from '../teams';
import type { SQL } from 'drizzle-orm';

vi.mock('./open-mailbox', () => ({
  openMailbox: vi.fn(async () => ({ id: 'c1', address: '' })),
  activatePendingMailbox: vi.fn(async () => {}),
  removePendingMailboxes: vi.fn(async () => {}),
}));
vi.mock('./mailboxes', async (actual) => ({
  ...(await actual<typeof import('./mailboxes')>()),
  pendingOn: vi.fn(async () => []),
}));
vi.mock('../teams', () => ({ attachDomain: vi.fn(async () => {}) }));
vi.mock('../../env', () => ({ env: {} }));
const outreachLive = vi.fn(async () => new Response(null, { status: 204 }));
const findProvider = (id: string) =>
  (id === 'aiinbx' ? { domainConnect: { live: outreachLive } } : undefined) as never;

const secret = 'whsec_test';
const env = {
  CONNECT_WEBHOOK_SECRET: secret,
  CLOUDFLARE_MAIL_ROUTING_TOKEN: 'token',
  CLOUDFLARE_MAIL_WORKER: 'zero-server-dev',
  CLOUDFLARE_SENDING_EVENTS_QUEUE: 'events-q',
  CLOUDFLARE_SENDING_EVENTS_TOKEN: 'events-token',
} as unknown as ZeroEnv;

const signed = async (body: string, t = Math.floor(Date.now() / 1000), key = secret) => {
  const k = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', k, new TextEncoder().encode(`${t}.${body}`));
  return `t=${t},v1=${Buffer.from(mac).toString('hex')}`;
};

/** Fake Cloudflare API: routing, catch-all, sending and event subscriptions, recording every call. */
let routingEnabled: boolean;
let routedTo: string | null;
let sendingNames: string[];
/** The account's Email Sending subscriptions, by domain; ids are `s-<domain>`. */
let subscribed: { domain: string; enabled?: boolean; queue?: string; events?: string[] }[];
let queueNames: string[];
let failPath: string | null;
const calls: string[] = [];
beforeEach(() => {
  routingEnabled = false;
  routedTo = null;
  sendingNames = [];
  subscribed = [];
  queueNames = ['events-q'];
  failPath = null;
  calls.length = 0;
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string, init?: RequestInit) => {
      const path = input.replace('https://api.cloudflare.com/client/v4', '');
      calls.push(`${init?.method ?? 'GET'} ${path}`);
      if (failPath && path.endsWith(failPath))
        return Response.json({ success: false, errors: [{ code: 1, message: 'no' }] });
      if (path.endsWith('/email/routing') && !init?.method)
        return Response.json({ success: true, result: { enabled: routingEnabled } });
      if (path.endsWith('/sending/subdomains') && !init?.method)
        return Response.json({ success: true, result: sendingNames.map((name) => ({ name })) });
      if (path.endsWith('/catch_all') && !init?.method)
        return Response.json({
          success: true,
          result: {
            enabled: !!routedTo,
            actions: [routedTo ? { type: 'worker', value: [routedTo] } : { type: 'drop' }],
          },
        });
      if (path === '/zones/z1')
        return Response.json({ success: true, result: { account: { id: 'a1' } } });
      if (path.startsWith('/accounts/a1/queues?'))
        return Response.json({
          success: true,
          result: queueNames.map((queue_name) => ({ queue_id: 'q1', queue_name })),
        });
      if (path.startsWith('/accounts/a1/event_subscriptions/subscriptions?')) {
        const page = Number(new URLSearchParams(path.split('?')[1]).get('page'));
        return Response.json({
          success: true,
          result: subscribed.slice((page - 1) * 50, page * 50).map((s) => ({
            id: `s-${s.domain}`,
            enabled: s.enabled ?? true,
            source: { type: 'email.sending', domain: s.domain },
            destination: { type: 'queues.queue', queue_id: s.queue ?? 'q1' },
            events: s.events ?? ['message.bounced', 'message.complained'],
          })),
        });
      }
      return Response.json({ success: true, result: {} });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('enableHostedMail', () => {
  it('turns on routing, the worker catch-all and sending', async () => {
    await enableHostedMail(env, 'z1', 'acme.test');
    expect(calls).toEqual([
      'GET /zones/z1/email/routing',
      'POST /zones/z1/email/routing/dns',
      'GET /zones/z1/email/routing/rules/catch_all',
      'PUT /zones/z1/email/routing/rules/catch_all',
      'GET /zones/z1/email/sending/subdomains',
      'POST /zones/z1/email/sending/subdomains',
      'GET /zones/z1',
      'GET /accounts/a1/queues?name=events-q',
      'GET /accounts/a1/event_subscriptions/subscriptions?per_page=50&page=1',
      'POST /accounts/a1/event_subscriptions/subscriptions',
    ]);
    const post = vi
      .mocked(fetch)
      .mock.calls.find(
        ([url, init]) =>
          String(url).endsWith('/event_subscriptions/subscriptions') && init?.method === 'POST',
      );
    expect(JSON.parse(String(post?.[1]?.body))).toEqual({
      name: 'events-q acme.test',
      enabled: true,
      source: { type: 'email.sending', zone_id: 'z1', domain: 'acme.test' },
      destination: { type: 'queues.queue', queue_id: 'q1' },
      events: ['message.complained', 'message.bounced'],
    });
  });

  it('skips what is already on, so a retry finishes a partial run', async () => {
    routingEnabled = true;
    routedTo = 'zero-server-dev';
    sendingNames = ['acme.test'];
    subscribed = [{ domain: 'other.test', queue: 'elsewhere' }, { domain: 'acme.test' }];
    await enableHostedMail(env, 'z1', 'acme.test');
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
  });

  it('finds a subscription past the first page, and adds only what is missing', async () => {
    routingEnabled = true;
    routedTo = 'zero-server-dev';
    sendingNames = ['acme.test'];
    subscribed = [
      ...Array.from({ length: 50 }, (_, i) => ({ domain: `d${i}.test` })),
      { domain: 'acme.test' },
    ];
    await enableHostedMail(env, 'z1', 'acme.test');
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([]);
    expect(calls.filter((c) => c.includes('subscriptions?'))).toHaveLength(2);
    subscribed = [];
    calls.length = 0;
    await enableHostedMail(env, 'z1', 'acme.test');
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([
      'POST /accounts/a1/event_subscriptions/subscriptions',
    ]);
  });

  it.each([
    ['disabled', { enabled: false }],
    ['pointed at another queue', { queue: 'elsewhere' }],
    ['missing an event', { events: ['message.bounced'] }],
  ])('corrects a subscription that is %s, in place', async (_, stale) => {
    routingEnabled = true;
    routedTo = 'zero-server-dev';
    sendingNames = ['acme.test'];
    subscribed = [{ domain: 'acme.test', ...stale }];
    await enableHostedMail(env, 'z1', 'acme.test');
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual([
      'PATCH /accounts/a1/event_subscriptions/subscriptions/s-acme.test',
    ]);
    const patch = vi.mocked(fetch).mock.calls.find(([, init]) => init?.method === 'PATCH');
    expect(JSON.parse(String(patch?.[1]?.body))).toEqual({
      enabled: true,
      destination: { type: 'queues.queue', queue_id: 'q1' },
      events: ['message.complained', 'message.bounced'],
    });
  });

  it('fails when the sending-events queue does not exist', async () => {
    queueNames = ['events-q-other'];
    await expect(enableHostedMail(env, 'z1', 'acme.test')).rejects.toThrow('not found');
    expect(calls).not.toContain('POST /accounts/a1/event_subscriptions/subscriptions');
  });

  it('keeps the routing token on zones and the events token on queues and subscriptions', async () => {
    await enableHostedMail(env, 'z1', 'acme.test');
    const tokens = vi
      .mocked(fetch)
      .mock.calls.map(([url, init]) => [
        String(url).includes('/accounts/'),
        new Headers(init?.headers).get('Authorization'),
      ]);
    expect(new Set(tokens.map(([account]) => account))).toEqual(new Set([true, false]));
    for (const [account, auth] of tokens)
      expect(auth).toBe(account ? 'Bearer events-token' : 'Bearer token');
  });

  it('refuses to run without the sending-events token', async () => {
    await expect(
      enableHostedMail({ ...env, CLOUDFLARE_SENDING_EVENTS_TOKEN: undefined }, 'z1', 'acme.test'),
    ).rejects.toThrow('CLOUDFLARE_SENDING_EVENTS_TOKEN');
    expect(calls).toEqual([]);
  });

  it('refuses to run without a sending-events queue', async () => {
    await expect(
      enableHostedMail({ ...env, CLOUDFLARE_SENDING_EVENTS_QUEUE: undefined }, 'z1', 'acme.test'),
    ).rejects.toThrow('CLOUDFLARE_SENDING_EVENTS_QUEUE');
    expect(calls).toEqual([]);
  });
});

describe('connectWebhook', () => {
  const event = {
    type: 'domain.live',
    session: {
      id: 's1',
      domain: 'Acme.test',
      reference: 'u1',
      zone: { host: 'cloudflare', id: 'z1' },
    },
  };
  type Row = { domain?: string; userId: string; state: string; details: object | null };
  const fakeDb = (
    start: Row | undefined,
    hasMailbox: boolean | object = false,
    settings?: object,
    saved?: { mailType: string },
  ) => {
    let row = start;
    const updates: unknown[] = [];
    const deletes: SQL[] = [];
    const db = {
      select: () => ({ from: () => ({ where: () => ({}) }) }),
      delete: () => ({ where: async (where: SQL) => void deletes.push(where) }),
      query: {
        connectSession: { findFirst: async () => saved },
        cloudflareMailDomain: { findFirst: async () => row },
        user: {
          findFirst: async () => ({ id: row?.userId, email: 'Ann.Lee+x@example.com', name: 'Ann' }),
        },
        hostedMailbox: {
          findFirst: async () => (hasMailbox === true ? {} : hasMailbox || undefined),
        },
        userSettings: { findFirst: async () => settings && { settings } },
      },
      insert: () => ({
        values: (v: Row) => ({
          onConflictDoUpdate: async ({ set }: { set: Partial<Row> }) =>
            void (row = !row ? v : row.state === 'live' ? row : { ...row, ...set }),
        }),
      }),
      update: () => ({
        // Like the real write: only a row that is not live yet, or is the owner's, changes.
        set: (v: Partial<Row>) => ({
          where: (where: SQL) => ({
            // Awaited without returning(): a plain update (the user's default mailbox).
            then: (done: (value: undefined) => void) => done(void updates.push(v)),
            returning: async () => {
              const { sql, params } = new PgDialect().sqlToQuery(where);
              const theirs = sql.includes('"user_id" = $3') && params[2] === row?.userId;
              if (row?.state === 'live' && !theirs) return [];
              updates.push(v);
              row = { ...row!, ...v };
              return [{ domain: row.domain }];
            },
          }),
        }),
      }),
    };
    return {
      withDb: (<T>(run: (d: never) => Promise<T>) => run(db as never)) as never,
      updates,
      deletes,
      row: () => row,
      setRow: (next: Row) => void (row = next),
    };
  };
  const post = async (body: unknown, header?: string) => {
    const text = JSON.stringify(body);
    return new Request('https://api.test/inbound/cloudflare', {
      method: 'POST',
      body: text,
      headers: { 'connect-signature': header ?? (await signed(text)) },
    });
  };

  it('refuses a bad signature', async () => {
    const { withDb } = fakeDb(undefined);
    expect(
      (
        await connectWebhook(
          await post(event, 't=1,v1=00'),
          { env, findProvider, withDb: withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(401);
  });

  it('hands a live domain to the provider of the mail type its session was started for', async () => {
    const outreach = fakeDb(undefined, false, undefined, { mailType: 'outreach' });
    const res = await connectWebhook(
      await post(event),
      { env, findProvider, withDb: outreach.withDb },
      cloudflareDomainLive,
    );
    expect(res.status).toBe(204);
    expect(outreachLive).toHaveBeenCalledWith(
      expect.objectContaining({ id: 's1' }),
      expect.anything(),
    );
    const unknown = fakeDb(undefined, false, undefined, { mailType: 'nope' });
    expect(
      (
        await connectWebhook(
          await post(event),
          { env, findProvider, withDb: unknown.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(422);
  });

  it('answers 400 to a signed event of the wrong shape', async () => {
    const bad = { type: 'domain.live', session: {} };
    expect(
      (
        await connectWebhook(
          await post(bad),
          { env, findProvider, withDb: fakeDb(undefined).withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(400);
  });

  it('sets up mail and marks the domain live', async () => {
    const { withDb, updates } = fakeDb({
      userId: 'u1',
      state: 'pending',
      details: { note: 'kept' },
    });
    expect(
      (
        await connectWebhook(
          await post(event),
          { env, findProvider, withDb: withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(calls).toContain('PUT /zones/z1/email/routing/rules/catch_all');
    expect(updates).toEqual([
      expect.objectContaining({ state: 'live', details: { zoneId: 'z1' } }),
    ]);
  });

  it("puts mail on the subdomain connect placed it on, leaving the domain's own mail alone", async () => {
    vi.mocked(openMailbox).mockClear();
    vi.mocked(pendingOn)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'stale' }]);
    const picked = { onboarding: { step: 'ready', domain: 'acme.test', localPart: 'hello' } };
    const db = fakeDb(undefined, false, picked);
    const sub = { ...event, session: { ...event.session, mailDomain: 'Mail.Acme.test' } };
    expect(
      (
        await connectWebhook(
          await post(sub),
          { env, findProvider, withDb: db.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    // Routing only for the subdomain: no apex routing, no catch-all (apex-only at Cloudflare).
    expect(calls.filter((c) => c.includes('/email/routing'))).toEqual([
      'POST /zones/z1/email/routing/dns',
    ]);
    const enable = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => String(url).endsWith('/email/routing/dns'));
    expect(JSON.parse(String(enable?.[1]?.body))).toEqual({ name: 'mail.acme.test' });
    expect(db.row()).toMatchObject({
      domain: 'mail.acme.test',
      state: 'live',
      details: { zoneId: 'z1', subdomain: true },
    });
    // The address picked at sign-up keeps its name, on the subdomain.
    expect(vi.mocked(openMailbox).mock.calls[0]?.[2]).toMatchObject({
      address: 'hello@mail.acme.test',
      domain: 'mail.acme.test',
    });
    // Sign-up's pending mailbox on the domain itself is stale: the subdomain one becomes the default.
    expect(pendingOn).toHaveBeenLastCalledWith(expect.anything(), 'acme.test', 'u1', true);
    expect(removePendingMailboxes).toHaveBeenLastCalledWith(expect.anything(), ['stale']);
    expect(db.updates).toContainEqual({ defaultConnectionId: 'c1' });
    // Their pending claim on the domain itself is done; only that row goes.
    expect(db.deletes.map((w) => new PgDialect().sqlToQuery(w))).toMatchObject([
      {
        sql: expect.stringMatching(/"domain" = \$1 and .*"user_id" = \$2 and .*"state" = \$3/),
        params: ['acme.test', 'u1', 'pending'],
      },
    ]);
    // A mail domain outside the connected domain is refused.
    const elsewhere = { ...event, session: { ...event.session, mailDomain: 'mail.other.test' } };
    expect(
      (
        await connectWebhook(
          await post(elsewhere),
          { env, findProvider, withDb: fakeDb(undefined).withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(400);
  });

  it('puts mail on a nested mail subdomain only, and a repeat opens no second mailbox or rule', async () => {
    // connect's subdomain entry: the owner typed outreach.acme.test, which already has mail.
    const nested = {
      ...event,
      session: { ...event.session, mailDomain: 'mail.outreach.acme.test' },
    };
    vi.mocked(openMailbox).mockClear();
    vi.mocked(pendingOn).mockResolvedValue([]);
    const first = fakeDb(undefined);
    const run = { env, findProvider, withDb: first.withDb };
    expect((await connectWebhook(await post(nested), run, cloudflareDomainLive)).status).toBe(204);
    expect(calls.filter((c) => c.includes('/email/routing'))).toEqual([
      'POST /zones/z1/email/routing/dns',
    ]);
    const enable = vi
      .mocked(fetch)
      .mock.calls.find(([url]) => String(url).endsWith('/email/routing/dns'));
    expect(JSON.parse(String(enable?.[1]?.body))).toEqual({ name: 'mail.outreach.acme.test' });
    expect(first.row()).toMatchObject({ domain: 'mail.outreach.acme.test', state: 'live' });
    expect(vi.mocked(openMailbox).mock.calls[0]?.[2]).toMatchObject({
      domain: 'mail.outreach.acme.test',
    });
    // The owner's pending claim on the connected domain goes.
    expect(first.deletes.map((w) => new PgDialect().sqlToQuery(w).params)).toEqual([
      ['acme.test', 'u1', 'pending'],
    ]);

    // The same event again, once its mailbox exists and sending is on.
    calls.length = 0;
    vi.mocked(openMailbox).mockClear();
    sendingNames = ['mail.outreach.acme.test'];
    subscribed = [{ domain: 'mail.outreach.acme.test' }];
    const again = fakeDb(first.row(), true);
    const repeat = { env, findProvider, withDb: again.withDb };
    expect((await connectWebhook(await post(nested), repeat, cloudflareDomainLive)).status).toBe(
      204,
    );
    // Only the idempotent subdomain MX/SPF call is repeated: no catch-all, no new sending or rule.
    expect(calls.filter((c) => !c.startsWith('GET'))).toEqual(['POST /zones/z1/email/routing/dns']);
    expect(openMailbox).not.toHaveBeenCalled();
    expect(again.row()?.details).toEqual({ zoneId: 'z1', subdomain: true });
  });

  it('asks connect to retry when Cloudflare fails, without marking it live', async () => {
    failPath = '/catch_all';
    const { withDb, updates } = fakeDb({ userId: 'u1', state: 'pending', details: {} });
    expect(
      (
        await connectWebhook(
          await post(event),
          { env, findProvider, withDb: withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(502);
    expect(updates).toEqual([]);
  });

  it('accepts events without an owner and non-live events without changes', async () => {
    const none = fakeDb(undefined);
    const ownerless = { ...event, session: { ...event.session, reference: undefined } };
    expect(
      (
        await connectWebhook(
          await post(ownerless),
          { env, findProvider, withDb: none.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    const pending = fakeDb({ userId: 'u1', state: 'pending', details: {} });
    expect(
      (
        await connectWebhook(
          await post({ ...event, type: 'domain.stalled' }),
          { env, findProvider, withDb: pending.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect([...none.updates, ...pending.updates, ...calls]).toEqual([]);
  });

  it('records a domain named in connect for its owner and opens their first mailbox', async () => {
    vi.mocked(openMailbox).mockClear();
    const db = fakeDb(undefined);
    const live = { ...event, session: { ...event.session, reference: 'u1' } };
    expect(
      (
        await connectWebhook(
          await post(live),
          { env, findProvider, withDb: db.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(db.row()).toMatchObject({ domain: 'acme.test', userId: 'u1' });
    expect(attachDomain).toHaveBeenCalledWith(expect.anything(), {
      domain: 'acme.test',
      userId: 'u1',
      mailProvider: 'cloudflare',
    });
    expect(openMailbox).toHaveBeenCalledWith(expect.anything(), env, {
      userId: 'u1',
      address: 'ann.lee@acme.test',
      domain: 'acme.test',
      name: 'Ann',
    });
  });

  it("turns on the owner's pending mailbox and drops anyone else's", async () => {
    const live = { ...event, session: { ...event.session, reference: 'u1' } };
    const pending = { status: 'pending', connectionId: 'p1', address: 'hello@acme.test' };
    vi.mocked(openMailbox).mockClear();
    vi.mocked(pendingOn).mockResolvedValueOnce([{ id: 'squat' }]);
    const db = fakeDb(undefined, pending);
    expect(
      (
        await connectWebhook(
          await post(live),
          { env, findProvider, withDb: db.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(pendingOn).toHaveBeenCalledWith(expect.anything(), 'acme.test', 'u1', false);
    expect(activatePendingMailbox).toHaveBeenCalledWith(
      expect.anything(),
      env,
      { connectionId: 'p1', address: 'hello@acme.test', name: 'Ann' },
      undefined,
    );
    expect(openMailbox).not.toHaveBeenCalled();
    expect(removePendingMailboxes).toHaveBeenCalledWith(expect.anything(), ['squat']);
  });

  it('a different domain than sign-up went live: its mailbox becomes the default, the stale one goes', async () => {
    const live = { ...event, session: { ...event.session, reference: 'u1' } };
    const signUp = { onboarding: { step: 'ready', domain: 'other.test', localPart: 'hello' } };
    vi.mocked(removePendingMailboxes).mockClear();
    vi.mocked(pendingOn)
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: 'stale' }]);
    const db = fakeDb(undefined, false, signUp);
    expect(
      (
        await connectWebhook(
          await post(live),
          { env, findProvider, withDb: db.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(pendingOn).toHaveBeenLastCalledWith(expect.anything(), 'other.test', 'u1', true);
    // Mail at the domain itself: no claim is dropped.
    expect(db.deletes).toEqual([]);
    expect(removePendingMailboxes).toHaveBeenLastCalledWith(expect.anything(), ['stale']);
    expect(db.updates).toContainEqual({ defaultConnectionId: 'c1' });
  });

  it('opens the address picked at sign-up, only for the domain it was picked for', async () => {
    const live = { ...event, session: { ...event.session, reference: 'u1' } };
    const picked = (domain: string) => ({
      onboarding: { step: 'accounts', domain, localPart: 'hello', displayName: 'Ann, Acme' },
    });
    vi.mocked(openMailbox).mockClear();
    await connectWebhook(
      await post(live),
      { env, findProvider, withDb: fakeDb(undefined, false, picked('acme.test')).withDb },
      cloudflareDomainLive,
    );
    expect(openMailbox).toHaveBeenCalledWith(
      expect.anything(),
      env,
      expect.objectContaining({ address: 'hello@acme.test', name: 'Ann, Acme' }),
    );
    vi.mocked(openMailbox).mockClear();
    await connectWebhook(
      await post(live),
      { env, findProvider, withDb: fakeDb(undefined, false, picked('other.test')).withDb },
      cloudflareDomainLive,
    );
    expect(openMailbox).toHaveBeenCalledWith(
      expect.anything(),
      env,
      expect.objectContaining({ address: 'ann.lee@acme.test', name: 'Ann' }),
    );
  });

  it('goes live for the owner even if the claim changes hands during setup', async () => {
    const db = fakeDb({ userId: 'u1', state: 'pending', details: {} });
    const cloudflare = fetch;
    vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) => {
      db.setRow({ userId: 'squatter', state: 'pending', details: {} });
      return cloudflare(...args);
    });
    await connectWebhook(
      await post(event),
      { env, findProvider, withDb: db.withDb },
      cloudflareDomainLive,
    );
    expect(db.row()).toMatchObject({ userId: 'u1', state: 'live' });
  });

  it('hands nothing over if the domain went live elsewhere during setup', async () => {
    vi.mocked(attachDomain).mockClear();
    const db = fakeDb({ userId: 'u1', state: 'pending', details: {} });
    const cloudflare = fetch;
    vi.stubGlobal('fetch', (...args: Parameters<typeof fetch>) => {
      db.setRow({ userId: 'other', state: 'live', details: {} });
      return cloudflare(...args);
    });
    expect(
      (
        await connectWebhook(
          await post(event),
          { env, findProvider, withDb: db.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(db.row()).toMatchObject({ userId: 'other' });
    expect(attachDomain).not.toHaveBeenCalled();
  });

  it("gives connect's owner a pending claim, never a live domain", async () => {
    vi.mocked(openMailbox).mockClear();
    const live = { ...event, session: { ...event.session, reference: 'u1' } };
    const squatted = fakeDb({ userId: 'squatter', state: 'pending', details: {} });
    expect(
      (
        await connectWebhook(
          await post(live),
          { env, findProvider, withDb: squatted.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(squatted.row()).toMatchObject({ userId: 'u1', state: 'live' });
    vi.mocked(openMailbox).mockClear();
    const other = fakeDb({ userId: 'owner', state: 'live', details: {} });
    expect(
      (
        await connectWebhook(
          await post(live),
          { env, findProvider, withDb: other.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(other.updates).toEqual([]);
    const already = fakeDb({ userId: 'u1', state: 'live', details: { zoneId: 'old' } }, true);
    calls.length = 0;
    expect(
      (
        await connectWebhook(
          await post(live),
          { env, findProvider, withDb: already.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(openMailbox).not.toHaveBeenCalled();
    // A repeat delivery for a live domain finishes setup steps it is missing, and asks connect
    // to retry while one fails.
    expect(calls).toContain('POST /accounts/a1/event_subscriptions/subscriptions');
    // And records the zone it is on now, where a removed mailbox's rule is looked for.
    expect(already.row()).toMatchObject({ userId: 'u1', state: 'live', details: { zoneId: 'z1' } });
    failPath = '/event_subscriptions/subscriptions';
    expect(
      (
        await connectWebhook(
          await post(live),
          { env, findProvider, withDb: already.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(502);
    expect(already.updates).toHaveLength(1);
  });

  it('ignores a session with no owner reference', async () => {
    const legacy = fakeDb({ userId: 'squatter', state: 'pending', details: {} });
    const live = { ...event, session: { ...event.session, reference: 'acme.test' } };
    expect(
      (
        await connectWebhook(
          await post(live),
          { env, findProvider, withDb: legacy.withDb },
          cloudflareDomainLive,
        )
      ).status,
    ).toBe(204);
    expect(legacy.row()).toMatchObject({ userId: 'squatter', state: 'pending' });
    expect([...legacy.updates, ...calls]).toEqual([]);
  });
});

describe('localPartOf', () => {
  it('turns a sign-in email into an address name', () => {
    expect(localPartOf('Ann.Lee+news@gmail.com')).toBe('ann.lee');
    expect(localPartOf('__@x.com')).toBe('hello');
  });
});
