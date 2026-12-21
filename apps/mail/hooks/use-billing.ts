import { useMutation, useQuery } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { clientEnv } from '@/lib/client-env';

/** 0mail's paid plan in billing-management (its plans/mail.json). */
const PRO_PLAN = 'mail-pro';

type Balance = { granted: number; remaining: number; unlimited: boolean; resetsAt: number | null };

const UNLIMITED: Balance = { granted: 0, remaining: 0, unlimited: true, resetsAt: null };
const NONE: Balance = { granted: 0, remaining: 0, unlimited: false, resetsAt: null };

/** A feature's balance in the shape the screens read. */
const feature = ({ granted, remaining, unlimited, resetsAt }: Balance) => ({
  total: granted,
  included_usage: granted,
  remaining,
  usage: granted - remaining,
  unlimited,
  enabled: unlimited || remaining > 0,
  nextResetAt: resetsAt,
});

/**
 * The company's billing, from billing-management: the same customer, plans and saved card as in
 * its other products. Local dev, or billing off, is treated as paid with everything unlimited.
 */
export const useBilling = () => {
  const on = clientEnv.billingEnabled && !import.meta.env.DEV;
  const trpc = useTRPC();
  const { data: account, isLoading } = useQuery(
    trpc.billing.account.queryOptions(undefined, { enabled: on }),
  );
  const checkout = useMutation(trpc.billing.checkout.mutationOptions());
  const portal = useMutation(trpc.billing.portal.mutationOptions());
  const balance = (id: string) => (on ? (account?.balances[id] ?? NONE) : UNLIMITED);
  return {
    isLoading: on && isLoading,
    // Billing lists only this product's plans; the linked-account add-on is not Pro.
    isPro: !on || !!account?.plans.some((p) => p.id === PRO_PLAN),
    hasPaymentMethod: !!account?.hasPaymentMethod,
    chatMessages: feature(balance('chat-messages')),
    brainActivity: feature(balance('brain-activity')),
    // Mailboxes are limited by the send plan (server lib/usage), not a billing balance.
    connections: feature(UNLIMITED),
    /** Checks out the Pro plan; billing comes back to `successUrl` (this app's origin only). */
    upgrade: async (successUrl?: string) =>
      window.location.assign((await checkout.mutateAsync({ plan: PRO_PLAN, successUrl })).url),
    openBillingPortal: async () => window.location.assign((await portal.mutateAsync()).url),
  };
};
