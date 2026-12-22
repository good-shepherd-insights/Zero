/**
 * Billing through billing-management, the only holder of the payment provider's key. The customer
 * is the business's Zitadel organization, so a company has one customer, one set of plans and one
 * saved card across every product it uses.
 */
import { combinePlans, planCatalog, type Plan } from './usage/plans';
import { findZitadelOrg, type Person } from './zitadel';
import type { BillingProvider, Usage } from './usage';
import { decodeJwt } from 'jose';
import type { DB } from '../db';
import { z } from 'zod';

type Db = Pick<DB, 'select'>;

export type BillingEnv = {
  /** Service binding to billing-management's Api entrypoint (wrangler.jsonc services). */
  BILLING: Pick<Fetcher, 'fetch'>;
  /** 0mail's product key from billing-management's POST /admin/products. */
  BILLING_API_KEY: string;
};

const accountSchema = z.object({
  plans: z.array(
    z.object({
      id: z.string(),
      status: z.string(),
      priced: z.boolean(),
      /** Set once it is canceled and ends with its paid period; left out, that isn't known. */
      canceledAt: z.number().nullish(),
    }),
  ),
  balances: z.record(
    z.string(),
    z.object({
      granted: z.number(),
      remaining: z.number(),
      unlimited: z.boolean(),
      resetsAt: z.number().nullable(),
    }),
  ),
  hasPaymentMethod: z.boolean(),
});
const urlSchema = z.object({ url: z.string() });

export class BillingError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Billing's own words for the refusal. */
    readonly reason?: string,
  ) {
    super(message);
  }
}

const call = async <S extends z.ZodType>(
  env: BillingEnv,
  schema: S,
  path: string,
  body?: object,
) => {
  // A service binding reads only the path.
  const res = await env.BILLING.fetch(new URL(path, 'https://billing'), {
    method: body ? 'POST' : 'GET',
    headers: { authorization: `Bearer ${env.BILLING_API_KEY}`, 'content-type': 'application/json' },
    body: body && JSON.stringify(body),
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const error = z.object({ error: z.string() }).safeParse(data).data?.error;
    throw new BillingError(res.status, `billing ${path}: ${error ?? res.status}`, error);
  }
  return schema.parse(data);
};

// Billing ids are [A-Za-z0-9_-]{1,128} (billing-management config.ts idPattern); a hash fits any key.
const idOf = async (key: string) =>
  [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

export const billing = (env: BillingEnv) => ({
  /** At every sign-in: billing finds or makes the customer of the org in this verified ID token. */
  link: (idToken: string) =>
    call(env, z.object({ org: z.string() }), '/v1/link', { token: idToken }),
  account: (org: string) => call(env, accountSchema, `/v1/account/${encodeURIComponent(org)}`),
  /** `amount` uses of `feature`; a repeated key is not counted twice. */
  use: async (org: string, feature: string, amount: number, key: string) =>
    call(env, z.object({ results: z.array(z.object({ state: z.string() })) }), '/v1/usage', {
      events: [{ id: await idOf(key), org, feature, amount }],
    }),
  // The person's own calls carry their ID token: billing takes the org and role from it, never from 0mail.
  checkout: (idToken: string, plan: string, successUrl: string) =>
    call(env, urlSchema, '/v1/checkout', { token: idToken, plan, successUrl }),
  /** Charges the card the company saved in any of its products; action_required when it has none. */
  purchase: (idToken: string, id: string, plan: string) =>
    call(
      env,
      z.object({ state: z.enum(['charged', 'uncertain', 'action_required']) }),
      '/v1/purchase',
      {
        token: idToken,
        id,
        plan,
      },
    ),
  /** Ends the plan with its paid period. */
  cancel: (idToken: string, plan: string) =>
    call(env, z.object({ canceled: z.literal(true) }), '/v1/cancel', { token: idToken, plan }),
  portal: (idToken: string, returnUrl: string) =>
    call(env, urlSchema, '/v1/portal', { token: idToken, returnUrl }),
});

/** billing-management's feature for each kind of usage (its plans/mail.json). */
const FEATURES: Record<Usage, string> = { sends: 'mail-sends', aiRuns: 'brain-activity' };

/**
 * Plans come from billing-management: a business is on the catalog plans whose id matches one its
 * company holds (send-plans.json keys = billing plan ids) taken together, else the default. Usage of a
 * business on a priced plan is recorded. People outside a business are never billed.
 */
export const billingManagementProvider = (env: BillingEnv): BillingProvider => {
  // Null for a person, and for a business that never signed in with Zitadel: neither is a customer.
  const orgOf = (db: Db, holder: string) =>
    holder.startsWith('business:') ? findZitadelOrg(db, holder.slice(9)) : null;
  const held = async (db: Db, holder: string) => {
    const org = await orgOf(db, holder);
    if (!org) return [];
    // A company billing doesn't know holds no plan: it links one before it sells it anything, and
    // unlinks none while a plan renews. Any other refusal leaves the plans unknown.
    const { plans } = await billing(env)
      .account(org)
      .catch((error) => {
        if (error instanceof BillingError && error.reason === 'org not linked')
          return { plans: [] };
        throw error;
      });
    return plans.map(({ id, status, canceledAt }) => ({
      id,
      active: status === 'active',
      renews: canceledAt === undefined ? undefined : canceledAt === null,
    }));
  };
  // shortcut: one billing call per lookup (each send asks twice); cache per request when send latency shows it.
  const planOf = async (db: Db, holder: string): Promise<Plan> => {
    const plans = planCatalog.plans();
    const active = (await held(db, holder)).filter((plan) => plan.active);
    return (
      combinePlans(active.flatMap(({ id }) => (Object.hasOwn(plans, id) ? [plans[id]!] : []))) ??
      planCatalog.defaultPlan()
    );
  };
  // Billing cancels only for the company's signed-in owner: their token names the company, and it
  // refuses one that expired.
  const canCancel = async (db: Db, holder: string, person: Person | null) =>
    person?.role === 'owner' &&
    person.orgId === (await orgOf(db, holder)) &&
    (decodeJwt(person.idToken).exp ?? 0) * 1000 > Date.now();
  return {
    planOf,
    used: async (db, holder, usage, amount, key) => {
      const org = await orgOf(db, holder);
      if (!org || !(await planOf(db, holder)).price.amount) return;
      const [result] = (await billing(env).use(org, FEATURES[usage], amount, key)).results;
      // 'pending' or 'uncertain' are a repeat or a provider timeout billing logs; a refusal is lost usage.
      if (!result || result.state === 'rejected')
        throw new Error(`usage ${result?.state ?? 'missing'}`);
    },
    held,
    canCancel,
    cancel: async (db, holder, planId, person) => {
      const plan = (await held(db, holder)).find(({ id }) => id === planId);
      if (!plan || plan.renews === false) return true;
      if (!person || !(await canCancel(db, holder, person))) return false;
      await billing(env).cancel(person.idToken, planId);
      return true;
    },
  };
};
