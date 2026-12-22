import { describe, expect, it, vi } from 'vitest';
import { planCatalog } from './usage/plans';
import type { Person } from './zitadel';
import { UnsecuredJWT } from 'jose';
import type { DB } from '../db';

vi.mock('./zitadel', () => ({
  findZitadelOrg: async (_db: unknown, id: string) => (id === 'unmapped' ? null : 'org1'),
}));

/** A billing binding that answers `account` for the account call and records usage calls. */
const binding = (account: { status: number; body: unknown }) => {
  const calls: { path: string; body: unknown }[] = [];
  const fetch = vi.fn(async (url: URL, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ path: url.pathname, body });
    if (url.pathname.startsWith('/v1/account/'))
      return Response.json(account.body, { status: account.status });
    if (url.pathname === '/v1/cancel') return Response.json({ canceled: true });
    return Response.json({ results: [{ state: 'recorded' }] });
  });
  return { env: { BILLING: { fetch }, BILLING_API_KEY: 'k' }, calls };
};
const db = { select: vi.fn() } as unknown as DB;
const { billingManagementProvider } = await import('./billing');
const pro = {
  plans: [{ id: 'mail-pro', status: 'active', priced: true, canceledAt: null }],
  balances: {},
  hasPaymentMethod: true,
};

describe('billingManagementProvider', () => {
  it('puts a business on the catalog plan its company holds, and records its sends', async () => {
    const { env, calls } = binding({ status: 200, body: pro });
    const provider = billingManagementProvider(env);
    expect((await provider.planOf(db, 'business:b1')).id).toBe('mail-pro');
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
    expect(await provider.planOf(db, 'business:unmapped')).toBe(planCatalog.defaultPlan());
    await provider.used(db, 'business:b1', 'aiRuns', 1, 'run-1');
    expect(calls.some((c) => c.path === '/v1/usage')).toBe(false);
  });

  const addOn = { id: 'mail-linked-account', status: 'active', priced: true, canceledAt: null };

  it('cancels a renewing plan for its owner only', async () => {
    const token = (expires: string) => new UnsecuredJWT().setExpirationTime(expires).encode();
    const owner = { idToken: token('1h'), orgId: 'org1', role: 'owner' } as Person;
    const cancel = async (plans: unknown[], person: Person | null) => {
      const { env, calls } = binding({ status: 200, body: { ...pro, plans } });
      const provider = billingManagementProvider(env);
      const ended = await provider.cancel(db, 'business:b1', addOn.id, person);
      return [ended, calls.find((c) => c.path === '/v1/cancel')?.body];
    };
    const asked = { token: owner.idToken, plan: addOn.id };
    expect(await cancel([addOn], owner)).toEqual([true, asked]);
    // Someone else, the owner of another company, or an owner signed in too long ago can't.
    for (const person of [
      { ...owner, role: 'admin' as const },
      { ...owner, orgId: 'org2' },
      { ...owner, idToken: token('-1h') },
      null,
    ])
      expect(await cancel([addOn], person)).toEqual([false, undefined]);
    // Nothing renews: on Pro alone, or canceled before.
    expect(await cancel(pro.plans, null)).toEqual([true, undefined]);
    expect(await cancel([{ ...addOn, canceledAt: 1 }], null)).toEqual([true, undefined]);
    // Billing doesn't say whether it renews: asked anyway, never taken as canceled.
    expect(await cancel([{ ...addOn, canceledAt: undefined }], owner)).toEqual([true, asked]);
    expect(await cancel([{ ...addOn, canceledAt: undefined }], null)).toEqual([false, undefined]);
  });

  it('gives a company the best mailbox allowance of all its plans', async () => {
    const outreach = { ...addOn, id: 'outreach', canceledAt: undefined };
    const { env } = binding({ status: 200, body: { ...pro, plans: [addOn, outreach] } });
    const plan = await billingManagementProvider(env).planOf(db, 'business:b1');
    expect(plan).toMatchObject({ id: 'outreach', mailboxes: { aiinbx: 1, aiinbxLinked: 1 } });
    expect(plan.mailboxes.google).toBe('unlimited');
  });

  it('fails a plan lookup when billing is down rather than guessing', async () => {
    const { env } = binding({ status: 500, body: { error: 'down' } });
    await expect(billingManagementProvider(env).planOf(db, 'business:b1')).rejects.toThrow('down');
  });
});
