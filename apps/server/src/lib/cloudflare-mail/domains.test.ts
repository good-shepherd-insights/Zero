import {
  cloudflareApi,
  ConnectDomainSetup,
  connectProductName,
  ManualDomainSetup,
  domainSetup,
  errorCodesOf,
  isReservedAddress,
  otherMailHost,
  RESERVED_RECORDS,
} from './domains';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { brand } from '../brand';
import { z } from 'zod';

const env = {
  CONNECT_URL: 'https://connect.test',
  CONNECT_API_KEY: 'ck_test',
  VITE_PUBLIC_APP_URL: 'https://app.test',
};

/** Whether a mailbox holds the address unregisterAddress frees. */
let taken = false;

/** One-table fake of the queries the domain setup providers make. */
const fakeDb = () => {
  const hostedMailbox = { findFirst: async () => (taken ? {} : undefined) };
  let row: { domain: string; userId: string; state: string; details: unknown } | undefined;
  const inserted: object[] = [];
  return {
    row: () => row,
    inserted,
    db: {
      // The latest connect session: the last one inserted.
      select: () => ({
        from: () => ({
          where: () => ({ orderBy: () => ({ limit: async () => inserted.slice(-1) }) }),
        }),
      }),
      query: {
        cloudflareMailDomain: { findFirst: async () => row },
        hostedMailbox,
      },
      transaction: (run: (tx: object) => unknown) => run({ query: { hostedMailbox } }),
      insert: () => ({
        values: (v: { domain: string; userId: string; state: string }) => ({
          then: (done: (value: undefined) => void) => done(void inserted.push(v)),
          onConflictDoUpdate: async ({ set }: { set: object }) =>
            void (row = !row
              ? { ...v, details: null }
              : row.state === 'live'
                ? row
                : { ...row, ...set }),
        }),
      }),
      update: () => ({ set: (v: object) => ({ where: async () => void Object.assign(row!, v) }) }),
    } as never,
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
  taken = false;
});

describe('domainSetup', () => {
  it('uses connect only when it is configured', () => {
    expect(domainSetup(fakeDb().db, env)).toBeInstanceOf(ConnectDomainSetup);
    expect(domainSetup(fakeDb().db, {})).toBeInstanceOf(ManualDomainSetup);
    expect(domainSetup(fakeDb().db, {})).not.toBeInstanceOf(ConnectDomainSetup);
  });
});

describe('ConnectDomainSetup', () => {
  it('opens a connect session without a domain, owned by the user', async () => {
    const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ id: 's1', url: 'https://connect.test/s/s1' }, { status: 201 }),
    );
    vi.stubGlobal('fetch', fetch);
    const db = fakeDb();
    const setup = new ConnectDomainSetup(db.db, env, []);
    const business = { mailType: 'business', reserved: RESERVED_RECORDS };
    expect(
      await setup.begin({ id: 'u1', email: 'ann@example.com', name: 'Ann' }, business),
    ).toEqual({
      setupUrl: 'https://connect.test/s/s1',
    });
    // The webhook finishes the domain with this type's provider.
    expect(db.inserted).toEqual([
      expect.objectContaining({ id: 's1', userId: 'u1', mailType: 'business' }),
    ]);
    expect(fetch.mock.calls[0]![0]).toBe('https://connect.test/v1/sessions');
    expect(JSON.parse(String(fetch.mock.calls[0]![1].body))).toEqual({
      returnUrl: 'https://app.test/mail/inbox',
      reference: 'u1',
      reserved: expect.arrayContaining([
        { type: 'MX', name: '@', content: 'route1.mx.cloudflare.net' },
        { type: 'TXT', name: '_dmarc', content: 'v=DMARC1; p=reject;' },
      ]),
      ownerEmail: 'ann@example.com',
      businessName: 'Ann',
      productName: brand.name,
    });
  });

  it('names the product only in a form connect accepts', () => {
    expect(connectProductName('Maryland Insights')).toBe('Maryland Insights');
    expect(connectProductName('x'.repeat(100))).toBe('x'.repeat(100));
    for (const bad of ['', '  ', 'x'.repeat(101), 'Mail\nApp', 'Mail\u200bApp', 'Mail\u2028App'])
      expect(connectProductName(bad)).toBeUndefined();
  });

  it('fails with the status and error codes, never the response text', async () => {
    const body = { errors: [{ code: 1001, message: 'ann@example.com is taken' }, { code: '7' }] };
    vi.stubGlobal('fetch', async () => Response.json(body, { status: 409 }));
    const begin = () =>
      new ConnectDomainSetup(fakeDb().db, env, []).begin(
        { id: 'u1', email: 'ann@example.com' },
        { mailType: 'business', reserved: RESERVED_RECORDS },
      );
    await expect(begin()).rejects.toThrow(/^connect: HTTP 409, codes 1001$/);
    vi.stubGlobal('fetch', async () => new Response('ann@example.com: bad', { status: 500 }));
    await expect(begin()).rejects.toThrow(/^connect: HTTP 500, codes none$/);
  });

  it('waits on the latest session until its domain has a mailbox, and not once connect forgot it', async () => {
    const db = fakeDb();
    const setup = new ConnectDomainSetup(db.db, env, []);
    expect(await setup.pending('u1')).toBeNull();
    db.inserted.push({ id: 's1', userId: 'u1', mailType: 'outreach', createdAt: new Date(0) });
    const reply = (body: object, status = 200) =>
      vi.stubGlobal('fetch', async () => Response.json(body, { status }));
    reply({ domain: null, status: 'needs_domain' });
    expect(await setup.pending('u1')).toBeNull();
    reply({ domain: 'Acme.test', status: 'pending' });
    expect(await setup.pending('u1')).toEqual({ domain: 'acme.test', since: new Date(0) });
    reply({ domain: 'acme.test', status: 'live' });
    expect(await setup.pending('u1')).toEqual({ domain: 'acme.test', since: new Date(0) });
    taken = true;
    expect(await setup.pending('u1')).toBeNull();
    reply({}, 404);
    expect(await setup.pending('u1')).toBeNull();
  });

  it("starts no session from the form, so nothing skips connect's first screen", async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    await new ConnectDomainSetup(fakeDb().db, env, []).start('acme.test', 'u1');
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('ManualDomainSetup.start', () => {
  it("takes over someone else's pending claim, never a live domain", async () => {
    const { db, row } = fakeDb();
    const setup = new ManualDomainSetup(db, {}, []);
    await setup.start('acme.test', 'squatter');
    expect((await setup.start('acme.test', 'owner')).ownerId).toBe('owner');
    row()!.state = 'live';
    expect((await setup.start('acme.test', 'squatter')).ownerId).toBe('owner');
  });
});

describe('ManualDomainSetup.registerAddress', () => {
  it("adds a routing rule on a customer's mail subdomain, which has no catch-all", async () => {
    const fetch = vi.fn(async (url: string, _init?: RequestInit) =>
      Response.json({
        success: true,
        result: url.includes('/zones?name=acme.test') ? [{ id: 'z1' }] : [],
      }),
    );
    vi.stubGlobal('fetch', fetch);
    const { db, row } = fakeDb();
    const setup = new ManualDomainSetup(
      db,
      { CLOUDFLARE_MAIL_ROUTING_TOKEN: 't', CLOUDFLARE_MAIL_WORKER: 'w' },
      [],
    );
    await setup.start('mail.acme.test', 'u1');
    await setup.registerAddress('ann@mail.acme.test');
    expect(fetch).not.toHaveBeenCalled(); // no subdomain flag: the apex catch-all covers it
    row()!.details = { zoneId: 'z1', subdomain: true };
    await setup.registerAddress('ann@mail.acme.test');
    const rule = fetch.mock.calls.find(([url]) => url.endsWith('/zones/z1/email/routing/rules'));
    expect(JSON.parse(String(rule?.[1]?.body)).matchers).toEqual([
      { type: 'literal', field: 'to', value: 'ann@mail.acme.test' },
    ]);
  });
});

describe('ManualDomainSetup.unregisterAddress', () => {
  it('deletes every rule for the address on a subdomain, across pages, and nothing else', async () => {
    const rule = (id: string, value: string) => ({
      id,
      matchers: [{ type: 'literal', field: 'to', value }],
    });
    // Page 1 is full, so page 2 is read; r1 is a repeat a timed-out add left.
    const page1 = [
      rule('r1', 'ann@mail.acme.test'),
      ...Array.from({ length: 49 }, (_, i) => rule(`o${i}`, `x${i}@mail.acme.test`)),
    ];
    const page2 = [rule('r2', 'ann@mail.acme.test'), { id: 'all', matchers: [{ type: 'all' }] }];
    const fetch = vi.fn(async (url: string, _init?: RequestInit) => {
      const result = url.includes('/zones?name=acme.test')
        ? [{ id: 'z1' }]
        : url.includes('page=1')
          ? page1
          : url.includes('page=2')
            ? page2
            : [];
      return Response.json({ success: true, result });
    });
    vi.stubGlobal('fetch', fetch);
    const { db, row } = fakeDb();
    const setup = new ManualDomainSetup(
      db,
      { CLOUDFLARE_MAIL_ROUTING_TOKEN: 't', CLOUDFLARE_MAIL_WORKER: 'w' },
      [],
    );
    await setup.start('mail.acme.test', 'u1');
    const noRule = await setup.addressRule('Ann@mail.acme.test');
    expect(noRule).toEqual({ needed: false }); // no subdomain flag: the apex catch-all, no rule
    await setup.unregisterAddress('Ann@mail.acme.test', noRule);
    expect(fetch).not.toHaveBeenCalled();
    row()!.details = { zoneId: 'z1', subdomain: true };
    const rule1 = await setup.addressRule('Ann@mail.acme.test');
    expect(rule1).toEqual({ needed: true, zoneId: 'z1' });
    // By the time of the wipe the domain's record is gone.
    row()!.details = null;
    await setup.unregisterAddress('Ann@mail.acme.test', rule1);
    const deleted = fetch.mock.calls
      .filter(([, init]) => init?.method === 'DELETE')
      .map(([url]) => url.split('/').pop());
    expect(deleted).toEqual(['r1', 'r2']);
    // Taken again before the deletes: the new mailbox keeps its rule.
    fetch.mockClear();
    taken = true;
    await setup.unregisterAddress('Ann@mail.acme.test', rule1);
    expect(fetch.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
  });

  it('is done when the zone is gone or was replaced: its rules went with it', async () => {
    let zones: { id: string }[] = [];
    const fetch = vi.fn(async (_url: string) => Response.json({ success: true, result: zones }));
    vi.stubGlobal('fetch', fetch);
    const setup = new ManualDomainSetup(
      fakeDb().db,
      { CLOUDFLARE_MAIL_ROUTING_TOKEN: 't', CLOUDFLARE_MAIL_WORKER: 'w' },
      [],
    );
    const remove = () =>
      setup.unregisterAddress('ann@mail.acme.test', { needed: true, zoneId: 'z1' });
    await remove();
    zones = [{ id: 'z2' }];
    await remove();
    expect(fetch.mock.calls.some(([url]) => url.includes('/rules'))).toBe(false);
  });
});

describe('cloudflareApi', () => {
  it('fails without the query, which names the domain', async () => {
    vi.stubGlobal('fetch', async () => Response.json({ success: false, errors: [{ code: 7003 }] }));
    await expect(cloudflareApi('t', '/zones?name=acme.test', z.unknown())).rejects.toThrow(
      /^Cloudflare API \/zones failed: codes 7003$/,
    );
  });
});

describe('errorCodesOf', () => {
  it('keeps only numeric codes', () => {
    const errors = [{ code: 10000, message: 'x' }, { code: '1' }, null, { code: NaN }];
    expect(errorCodesOf({ errors })).toEqual([10000]);
    expect(errorCodesOf({ errors: 'x' })).toEqual([]);
    expect(errorCodesOf(null)).toEqual([]);
  });
});

describe('isReservedAddress', () => {
  const env = {
    CLOUDFLARE_MAIL_SHARED_DOMAINS: 'shared.test',
    CLOUDFLARE_MAIL_WELCOME_FROM: 'Welcome@shared.test',
  };
  it('reserves role addresses and the welcome sender on shared domains only', () => {
    for (const address of ['postmaster@shared.test', 'Abuse@Shared.test', 'welcome@shared.test'])
      expect(isReservedAddress(env, address), address).toBe(true);
    expect(isReservedAddress(env, 'ann@shared.test')).toBe(false);
    expect(isReservedAddress(env, 'postmaster@customer.test')).toBe(false);
  });
  it('adds configured names to the roles, never replacing them, and ignores blanks', () => {
    const more = { ...env, CLOUDFLARE_MAIL_RESERVED_LOCAL_PARTS: ' Boss ,, ' };
    expect(isReservedAddress(more, 'boss@shared.test')).toBe(true);
    expect(isReservedAddress(more, 'abuse@shared.test')).toBe(true);
    expect(
      isReservedAddress({ ...env, CLOUDFLARE_MAIL_RESERVED_LOCAL_PARTS: '' }, 'abuse@shared.test'),
    ).toBe(true);
    expect(isReservedAddress(more, '@shared.test')).toBe(false);
  });
});

describe('otherMailHost', () => {
  it('names a mail server that is not Email Routing, so the switch must be confirmed', () => {
    expect(otherMailHost(['inbound-smtp.us-east-1.amazonaws.com'])).toBe(
      'inbound-smtp.us-east-1.amazonaws.com',
    );
    expect(otherMailHost(['route1.mx.cloudflare.net', 'route2.mx.cloudflare.net'])).toBeNull();
    expect(otherMailHost([])).toBeNull();
  });
});
