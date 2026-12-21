import { billingManagementProvider } from './billing';
import { describe, expect, it, vi } from 'vitest';
import { planCatalog } from './usage/plans';

vi.mock('./zitadel', () => ({ zitadelOrgOf: async () => 'org1' }));

/** A billing binding that answers `account` for the account call and records usage calls. */
const binding = (account: { status: number; body: unknown }) => {
  const calls: { path: string; body: unknown }[] = [];
  const fetch = vi.fn(async (url: URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path: url.pathname, body });
    if (url.pathname.startsWith('/v1/account/'))
      return Response.json(account.body, { status: account.status });
    return Response.json({ results: [{ state: 'recorded' }] });
  });
  return { env: { BILLING: { fetch }, BILLING_API_KEY: 'k' }, calls };
};
const db = { select: vi.fn() };
const pro = {
  plans: [{ id: 'mail-pro', status: 'active', priced: true }],
  balances: {},
  hasPaymentMethod: true,
};

describe('billingManagementProvider', () => {
  it('puts a business on the catalog plan its company holds, and records its sends', async () => {
    const { env, calls } = binding({ status: 200, body: pro });
    const provider = billingManagementProvider(env);
    expect((await provider.planOf(db, 'business:b1')).name).toBe('Pro');
    await provider.used(db, 'business:b1', 'sends', 3, 'msg-1');
    expect(calls.at(-1)).toMatchObject({
      path: '/v1/usage',
      body: { events: [{ org: 'org1', feature: 'mail-sends', amount: 3 }] },
    });
    await provider.used(db, 'business:b1', 'aiRuns', 1, 'run-1');
    expect(calls.at(-1)?.body).toMatchObject({
      events: [{ feature: 'brain-activity', amount: 1 }],
    });
  });

  it('keeps an unlinked company and people outside a business on the default plan, unbilled', async () => {
    const { env, calls } = binding({ status: 403, body: { error: 'org not linked' } });
    const provider = billingManagementProvider(env);
    expect(await provider.planOf(db, 'business:b1')).toBe(planCatalog.defaultPlan());
    expect(await provider.planOf(db, 'user:u1')).toBe(planCatalog.defaultPlan());
    await provider.used(db, 'business:b1', 'aiRuns', 1, 'run-1');
    expect(calls.some((c) => c.path === '/v1/usage')).toBe(false);
  });

  it('fails a plan lookup when billing is down rather than guessing', async () => {
    const { env } = binding({ status: 500, body: { error: 'down' } });
    await expect(billingManagementProvider(env).planOf(db, 'business:b1')).rejects.toThrow('down');
  });
});
