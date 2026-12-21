import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../env', () => ({ env: {} }));
vi.mock('../teams', () => ({
  attachDomain: vi.fn(async () => {}),
  memberBusiness: vi.fn(async () => [{ id: 'biz' }]),
}));
vi.mock('../cloudflare-mail/open-mailbox', () => ({ openHostedMailbox: vi.fn(async () => ({})) }));
const domain = { id: 'dom_1', name: 'acme.test', verified_at: null as string | null };
const aiInbxApi = vi.fn(async (_key: string, path: string, init: RequestInit) => {
  if (path.startsWith('/domains?')) return { data: [] };
  // POST /domains answers for the name it was given; its MX sits on that name.
  const name = init.body ? (JSON.parse(String(init.body)) as { name: string }).name : domain.name;
  return {
    ...domain,
    name,
    records: [
      { type: 'TXT', name: 'aibx._domainkey', value: 'k=rsa; p=abc' },
      { type: 'MX', name, value: '10 in.aiinbx.test' },
    ],
  };
});
vi.mock('../driver/aiinbx', () => ({
  aiInbxApi,
  aiInbxSpace: vi.fn(async () => 'spc_1'),
}));

const { aiInbxDomainLive, zoneRecord } = await import('./aiinbx-domain');
const { openHostedMailbox } = await import('../cloudflare-mail/open-mailbox');

const session = {
  id: 's1',
  domain: 'Acme.test',
  reference: 'u1',
  zone: { host: 'cloudflare', id: 'z1' },
};
const env = { AIINBX_API_KEY: 'key', CLOUDFLARE_DNS_TOKEN: 'dns' } as never;
const db = {
  query: {
    user: { findFirst: async () => ({ id: 'u1', email: 'ann@example.com', name: 'Ann' }) },
    hostedMailbox: { findFirst: async () => undefined },
  },
};
const run = {
  env,
  findProvider: () => undefined,
  withDb: (<T>(work: (d: never) => Promise<T>) => work(db as never)) as never,
};

/** Cloudflare DNS: `zone` holds what is there; POSTs add to it. */
let zone: { type: string; name: string; content: string }[] = [];
beforeEach(() => {
  zone = [];
  domain.verified_at = null;
  vi.clearAllMocks();
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') zone.push(JSON.parse(String(init.body)));
      const query = new URL(url).searchParams;
      const result = zone.filter(
        (r) => r.type === query.get('type') && r.name === query.get('name'),
      );
      return Response.json({ success: true, errors: [], result });
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe('aiInbxDomainLive', () => {
  it('writes the records once and waits for DKIM before opening a mailbox', async () => {
    expect((await aiInbxDomainLive(session, run)).status).toBe(503);
    expect(zone).toEqual([
      { type: 'TXT', name: 'aibx._domainkey.acme.test', content: 'k=rsa; p=abc', ttl: 1 },
      { type: 'MX', name: 'acme.test', content: 'in.aiinbx.test', priority: 10, ttl: 1 },
    ]);
    expect(openHostedMailbox).not.toHaveBeenCalled();

    domain.verified_at = '2026-12-21T00:00:00Z';
    expect((await aiInbxDomainLive(session, run)).status).toBe(204);
    // A repeat delivery adds nothing already there.
    expect(zone).toHaveLength(2);
    expect(openHostedMailbox).toHaveBeenCalledWith(
      expect.anything(),
      env,
      expect.objectContaining({ address: 'ann@acme.test', providerId: 'aiinbx', welcome: false }),
    );
  });

  it('puts outreach on the mail subdomain connect placed it on, nested too, and nowhere else', async () => {
    domain.verified_at = '2026-12-21T00:00:00Z';
    const nested = { ...session, mailDomain: 'mail.outreach.acme.test' };
    expect((await aiInbxDomainLive(nested, run)).status).toBe(204);
    expect(aiInbxApi).toHaveBeenCalledWith(
      'key',
      '/domains',
      expect.objectContaining({
        body: JSON.stringify({ name: 'mail.outreach.acme.test', space_id: 'spc_1' }),
      }),
    );
    // Only AI Inbx's records, all on the subdomain; no Email Routing call (so no catch-all).
    expect(zone.map((r) => r.name)).toEqual([
      'aibx._domainkey.mail.outreach.acme.test',
      'mail.outreach.acme.test',
    ]);
    const urls = vi.mocked(fetch).mock.calls.map(([url]) => String(url));
    expect(urls.some((url) => url.includes('/email/'))).toBe(false);
    expect(openHostedMailbox).toHaveBeenCalledWith(
      expect.anything(),
      env,
      expect.objectContaining({ address: 'ann@mail.outreach.acme.test' }),
    );
    // The same event again adds no record and opens no second mailbox.
    vi.mocked(openHostedMailbox).mockClear();
    db.query.hostedMailbox.findFirst = async () => ({}) as never;
    expect((await aiInbxDomainLive(nested, run)).status).toBe(204);
    expect(zone).toHaveLength(2);
    expect(openHostedMailbox).not.toHaveBeenCalled();
    db.query.hostedMailbox.findFirst = async () => undefined;
  });

  it('waits, without setup, until AI Inbx and DNS are configured', async () => {
    expect((await aiInbxDomainLive(session, { ...run, env: {} as never })).status).toBe(503);
    expect(aiInbxApi).not.toHaveBeenCalled();
  });
});

describe('zoneRecord', () => {
  it('takes relative or full names, and an MX priority from its value', () => {
    expect(zoneRecord({ type: 'TXT', name: '@', value: 'v' }, 'a.test').name).toBe('a.test');
    expect(zoneRecord({ type: 'TXT', name: 'b.a.test', value: 'v' }, 'a.test').name).toBe(
      'b.a.test',
    );
    expect(zoneRecord({ type: 'MX', name: 'b', value: 'mx.test' }, 'a.test')).toEqual({
      type: 'MX',
      name: 'b.a.test',
      content: 'mx.test',
      priority: 10,
    });
  });
});
