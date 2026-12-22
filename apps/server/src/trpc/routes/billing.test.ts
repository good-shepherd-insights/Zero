import { expect, it, vi } from 'vitest';

const refusal = vi.hoisted(() => ({ status: 0 }));
vi.mock('../../env', () => ({ env: {} }));
vi.mock('../../lib/server-utils', () => ({ withDb: vi.fn() }));
vi.mock('../../lib/zitadel', () => ({ personOf: vi.fn() }));
vi.mock('../../lib/billing', async (actual) => {
  const real = await actual<typeof import('../../lib/billing')>();
  return {
    ...real,
    billing: () => ({
      portal: async () => {
        throw new real.BillingError(refusal.status, 'billing /v1/portal: words', 'words');
      },
    }),
  };
});
const { withDb } = await import('../../lib/server-utils');
const { billingRouter } = await import('./billing');

const portal = () => billingRouter.createCaller({ sessionUser: { id: 'ann' } } as never).portal();

it("shows billing's refusals by reason, its own words only in the cause", async () => {
  vi.mocked(withDb).mockResolvedValueOnce(null);
  await expect(portal()).rejects.toMatchObject({ reason: 'billingSignIn' });
  for (const [status, reason, code] of [
    [401, 'billingSignIn', 'UNAUTHORIZED'],
    [403, 'billingOwnerOnly', 'FORBIDDEN'],
    [409, 'billingFailed', 'CONFLICT'],
    [502, 'billingFailed', 'SERVICE_UNAVAILABLE'],
  ] as const) {
    refusal.status = status;
    vi.mocked(withDb).mockResolvedValueOnce({ idToken: 't', orgId: 'o' });
    const error = await portal().catch((caught: unknown) => caught);
    expect(error).toMatchObject({ reason, code, message: reason, detail: undefined });
    expect(error).toMatchObject({ cause: { message: 'billing /v1/portal: words' } });
  }
});
