import { aiWorkflowsOf, planCatalog, type PlanHolder } from '.';
import { describe, expect, it, vi } from 'vitest';
import type { DB } from '../../db';

vi.mock('../../env', () => ({ env: { BILLING_PROVIDER: 'billing-management' } }));
// The company on Pro is 'business:pro'; every other holder is on the catalog's default (Free).
vi.mock('../billing', () => ({
  billingManagementProvider: () => ({
    planOf: async (_db: unknown, holder: PlanHolder) =>
      holder === 'business:pro' ? planCatalog.plans()['mail-pro'] : planCatalog.defaultPlan(),
    used: async () => {},
  }),
}));

describe('aiWorkflowsOf with a billing provider', () => {
  it('runs the AI mail workflows on Pro and not on Free (send-plans.json)', async () => {
    expect(await aiWorkflowsOf({} as DB, 'business:pro')).toBe(true);
    expect(await aiWorkflowsOf({} as DB, 'business:free')).toBe(false);
    expect(await aiWorkflowsOf({} as DB, 'user:solo')).toBe(false);
  });
});
