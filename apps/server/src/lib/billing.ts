/**
 * Billing through billing-management, the only holder of the payment provider's key. The customer
 * is the business's Zitadel organization, so a company has one customer, one set of plans and one
 * saved card across every product it uses.
 */
import { planCatalog, type Plan } from './usage/plans';
import type { BillingProvider, Usage } from './usage';
import { zitadelOrgOf } from './zitadel';
import type { DB } from '../db';

type Db = Pick<DB, 'select'>;
import { z } from 'zod';

export type BillingEnv = {
  /** Service binding to billing-management's Api entrypoint (wrangler.jsonc services). */
  BILLING: Pick<Fetcher, 'fetch'>;
  /** 0mail's product key from billing-management's POST /admin/products. */
  BILLING_API_KEY: string;
};

const accountSchema = z.object({
  plans: z.array(z.object({ id: z.string(), status: z.string(), priced: z.boolean() })),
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
    throw new BillingError(res.status, `billing ${path}: ${error ?? res.status}`);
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
  portal: (idToken: string, returnUrl: string) =>
    call(env, urlSchema, '/v1/portal', { token: idToken, returnUrl }),
});

/** billing-management's feature for each kind of usage (its plans/mail.json). */
const FEATURES: Record<Usage, string> = { sends: 'mail-sends', aiRuns: 'brain-activity' };

/**
 * Plans come from billing-management: a business is on the highest catalog plan whose id matches
 * one its company holds (send-plans.json keys = billing plan ids), else the default. Usage of a
 * business on a priced plan is recorded. People outside a business are never billed.
 */
export const billingManagementProvider = (env: BillingEnv): BillingProvider => {
  const orgOf = (db: Db, holder: string) =>
    holder.startsWith('business:') ? zitadelOrgOf(db, holder.slice(9)) : null;
  // shortcut: one billing call per lookup (each send asks twice); cache per request when send latency shows it.
  const planOf = async (db: Db, holder: string): Promise<Plan> => {
    const org = await orgOf(db, holder);
    if (!org) return planCatalog.defaultPlan();
    // 403: billing doesn't know the company until its next sign-in links it; until then, the default.
    const account = await billing(env)
      .account(org)
      .catch((error: unknown) => {
        if (error instanceof BillingError && error.status === 403) return null;
        throw error;
      });
    const held = (account?.plans ?? []).filter((p) => p.status === 'active');
    const plans = planCatalog.plans();
    // An add-on can be held beside a plan: the highest rank wins, as in the catalog.
    const [best] = held
      .flatMap(({ id }) => (Object.hasOwn(plans, id) ? [plans[id]!] : []))
      .sort((a, b) => b.rank - a.rank);
    return best ?? planCatalog.defaultPlan();
  };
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
  };
};
