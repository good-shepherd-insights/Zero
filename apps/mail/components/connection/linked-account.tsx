/**
 * Linking a person's own Gmail or Outlook to send outreach (server: connections.aiinbxLinked):
 * the price and limits before paying, and the linked account's row in Settings › Connections.
 */
import { emailProviders, LINK_ACCOUNT_PATH } from '@/lib/constants';
import { RadioGroup, RadioGroupItem } from '../ui/radio-group';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { UsageMeter } from '../usage/usage-meter';
import { useBilling } from '@/hooks/use-billing';
import { formatPrice } from '@/lib/format-price';
import { formatDateTime } from '@/lib/timezones';
import { planName } from '@/lib/catalog-text';
import { errorText } from '@/lib/error-text';
import { BrandLogo } from '../brand-logo';
import { m } from '@/paraglide/messages';
import { Settings2 } from 'lucide-react';
import { Button } from '../ui/button';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

type Account = 'google' | 'microsoft';
const SIGN_IN = { google: 'Google', microsoft: 'Microsoft' } as const;
const number = new Intl.NumberFormat();

/** Only an owner can add the plan again. */
const endingText = (canBuy: boolean) =>
  canBuy ? m['linkedAccount.ending']() : m['linkedAccount.endingMember']();

const providerOf = (account: Account) => emailProviders.find((p) => p.providerId === account)!;

/** When sending starts again; limits count in UTC days and months. */
const resets = () => {
  const now = new Date();
  const [year, month, day] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
  return {
    day: formatDateTime(Date.UTC(year, month, day + 1), { timeStyle: 'short' }),
    month: formatDateTime(Date.UTC(year, month + 1), {
      month: 'long',
      day: 'numeric',
      timeZone: 'UTC',
    }),
  };
};

/** Opens the account's own sign-in page. */
const useStartLink = () => {
  const { mutateAsync, isPending } = useMutation(
    useTRPC().connections.aiinbxLinked.start.mutationOptions(),
  );
  return {
    isPending,
    start: async (input: { account: Account; connectionId?: string }) => {
      try {
        window.location.assign((await mutateAsync(input)).url);
      } catch (error) {
        toast.error(errorText(error, m['linkedAccount.failed']()));
      }
    },
  };
};

export function LinkedAccountForm({ onFree }: { onFree: () => void }) {
  const trpc = useTRPC();
  const { data: offer, refetch } = useQuery(trpc.connections.aiinbxLinked.offer.queryOptions());
  const purchase = useMutation(trpc.billing.purchase.mutationOptions());
  const checkout = useMutation(trpc.billing.checkout.mutationOptions());
  const { hasPaymentMethod } = useBilling();
  const link = useStartLink();
  const [picked, setPicked] = useState<Account>();
  // One per form, so a retry after an unclear answer never charges twice.
  const [purchaseId] = useState(() => crypto.randomUUID());
  if (!offer?.accounts.length) return null;

  const account = picked ?? offer.accounts[0]!;
  const { name } = providerOf(account);
  const price = formatPrice(offer.plan.price);
  const { limits } = offer;
  const business = offer.business ?? m['linkedAccount.yourBusiness']();
  const mustPay = !offer.covered;

  const submit = async () => {
    try {
      if (mustPay) {
        const { state } = await purchase.mutateAsync({ id: purchaseId, plan: offer.plan.id });
        if (state === 'action_required') {
          const successUrl = `${window.location.origin}${LINK_ACCOUNT_PATH}`;
          const { url } = await checkout.mutateAsync({ plan: offer.plan.id, successUrl });
          return window.location.assign(url);
        }
        void refetch();
        if (state === 'uncertain') return toast.error(m['linkedAccount.paymentUnclear']());
      }
      await link.start({ account });
    } catch (error) {
      void refetch();
      toast.error(errorText(error, m['linkedAccount.failed']()));
    }
  };

  const facts = [
    [
      m['linkedAccount.monthly']({ count: number.format(limits.monthly) }),
      m['linkedAccount.monthlyHow']({ days: offer.backfillDays }),
    ],
    [
      m['linkedAccount.daily']({ count: number.format(limits.daily) }),
      m['linkedAccount.dailyHow'](),
    ],
    [m['linkedAccount.atLimit'](), m['linkedAccount.atLimitHow']()],
    limits.received && [
      m['linkedAccount.received']({ count: number.format(limits.received) }),
      m['linkedAccount.receivedHow']({ account: name }),
    ],
    [m['linkedAccount.stays']({ account: name }), m['linkedAccount.staysHow']({ account: name })],
  ].filter((fact) => !!fact);

  return (
    <div className="mt-2 flex flex-col gap-4">
      {offer.accounts.length > 1 && (
        <fieldset className="min-w-0">
          <legend className="pb-2 text-sm font-semibold">{m['linkedAccount.which']()}</legend>
          <RadioGroup
            value={account}
            onValueChange={(value) => setPicked(offer.accounts.find((a) => a === value))}
            className="grid-cols-2"
          >
            {offer.accounts.map((option) => {
              const { icon: Icon, name } = providerOf(option);
              return (
                <label
                  key={option}
                  className={cn(
                    '[&>svg]:size-4.5 flex h-12 cursor-pointer items-center gap-2.5 rounded-xl border px-3.5 text-sm font-medium',
                    option === account && 'border-foreground',
                  )}
                >
                  <Icon />
                  <span className="flex-1">{name}</span>
                  <RadioGroupItem value={option} aria-label={name} />
                </label>
              );
            })}
          </RadioGroup>
        </fieldset>
      )}
      <dl className="divide-y">
        {facts.map(([term, detail]) => (
          <div key={term} className="flex flex-col gap-0.5 py-2.5 first:pt-0 sm:flex-row sm:gap-4">
            <dt className="sm:w-42 shrink-0 text-sm font-medium">{term}</dt>
            <dd className="text-muted-foreground text-[13px]">{detail}</dd>
          </div>
        ))}
      </dl>
      {offer.billed && (
        <div className="bg-muted flex items-center gap-2.5 rounded-xl px-3.5 py-3">
          <span className="bg-surface flex size-8 shrink-0 items-center justify-center rounded-lg">
            <BrandLogo size={22} />
          </span>
          <div className="min-w-0">
            <p className="text-sm font-medium">
              {mustPay ? m['linkedAccount.price']({ price }) : m['linkedAccount.paid']()}
            </p>
            <p className="text-muted-foreground text-[13px]">
              {!mustPay
                ? offer.ending
                  ? endingText(offer.canBuy)
                  : m['linkedAccount.paidHow']()
                : !offer.canBuy
                  ? m['linkedAccount.ownerOnly']({ business })
                  : hasPaymentMethod
                    ? m['linkedAccount.cardOnFile']({ business })
                    : m['linkedAccount.cardNext']()}
            </p>
          </div>
        </div>
      )}
      <div className="flex flex-col gap-1">
        {(!mustPay || offer.canBuy) && (
          <Button
            className="h-11 w-full rounded-lg text-sm"
            onClick={submit}
            disabled={purchase.isPending || checkout.isPending || link.isPending || offer.full}
          >
            {offer.full
              ? m['linkedAccount.full']()
              : mustPay
                ? m['linkedAccount.pay']({ price, signIn: SIGN_IN[account] })
                : m['linkedAccount.continue']({ signIn: SIGN_IN[account] })}
          </Button>
        )}
        <Button
          variant="ghost"
          className="text-muted-foreground h-11 w-full text-[13px] font-normal"
          onClick={onFree}
        >
          {m['linkedAccount.free']({ account: name })}
        </Button>
      </div>
    </div>
  );
}

const useLinkedUsage = (connectionId: string) =>
  useQuery(useTRPC().connections.aiinbxLinked.usage.queryOptions({ connectionId })).data;

/** The logo of the service a linked account signs in to. */
export function LinkedAccountLogo({ connectionId }: { connectionId: string }) {
  const usage = useLinkedUsage(connectionId);
  if (!usage) return null;
  const { icon: Icon } = providerOf(usage.account);
  return <Icon />;
}

/** The plan paying for a linked account. */
export function LinkedAccountPlan({ connectionId }: { connectionId: string }) {
  const plan = useLinkedUsage(connectionId)?.plan;
  if (!plan?.price.amount) return null;
  return (
    <span className="bg-muted text-muted-foreground inline-block rounded-md px-2 py-0.5 text-xs">
      {m['sending.planPrice']({ name: planName(plan.id), price: formatPrice(plan.price) })}
    </span>
  );
}

/** Before a linked account goes: whether the plan bought only for it goes too. */
export function LinkedPlanNote({ connectionId }: { connectionId: string }) {
  const usage = useLinkedUsage(connectionId);
  const { data: offer } = useQuery(useTRPC().connections.aiinbxLinked.offer.queryOptions());
  if (!usage?.addOn || !offer) return null;
  const price = formatPrice(usage.plan.price);
  return (
    <p className="text-muted-foreground text-center text-[13px] sm:text-left">
      {offer.ending
        ? m['linkedAccount.planCanceled']({ price })
        : offer.canBuy
          ? m['linkedAccount.planEnds']({ price })
          : m['linkedAccount.planStays']({
              price,
              business: offer.business ?? m['linkedAccount.yourBusiness'](),
            })}
    </p>
  );
}

/**
 * Before a person's own account goes, with the linked accounts `connectionIds`: what happens to the
 * plan. A business's only owner takes it with them, also when only others use it.
 */
export function DeletedPlanNotes({ connectionIds }: { connectionIds: string[] }) {
  const { data: offer } = useQuery(useTRPC().connections.aiinbxLinked.offer.queryOptions());
  if (offer?.onlyOwner && offer.addOn && !offer.ending)
    return (
      <p className="text-muted-foreground text-center text-[13px] sm:text-left">
        {m['linkedAccount.planEndsWithYou']({ price: formatPrice(offer.addOn.price) })}
      </p>
    );
  return connectionIds.map((id) => <LinkedPlanNote key={id} connectionId={id} />);
}

/** Opens the account's sending hours and pace. That page is about the mailbox in use. */
export function LinkedAccountSettings({ connectionId }: { connectionId: string }) {
  const setDefault = useMutation(useTRPC().connections.setDefault.mutationOptions());
  const open = async () => {
    try {
      await setDefault.mutateAsync({ connectionId });
      // A full load, so nothing of the mailbox used before stays on screen.
      window.location.assign('/settings/sending');
    } catch (error) {
      toast.error(errorText(error, m['common.navUser.failedToSwitchAccount']()));
    }
  };
  return (
    <Button
      variant="ghost"
      size="icon"
      className="text-muted-foreground size-8"
      aria-label={m['linkedAccount.settings']()}
      disabled={setDefault.isPending}
      onClick={open}
    >
      <Settings2 className="size-4" />
    </Button>
  );
}

/** Under a linked account's row: its meters, or what stopped it. */
export function LinkedAccountStatus({
  connectionId,
  disconnected,
}: {
  connectionId: string;
  disconnected: boolean;
}) {
  const usage = useLinkedUsage(connectionId);
  const { data: offer } = useQuery(useTRPC().connections.aiinbxLinked.offer.queryOptions());
  const link = useStartLink();
  if (!usage) return null;

  const reset = resets();
  const received = number.format(usage.received);
  if (disconnected && offer && !offer.covered)
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-muted-foreground text-[13px]">{m['linkedAccount.planEnded']()}</p>
        <Button asChild className="h-8 rounded-lg px-3 text-[13px]">
          <a href={LINK_ACCOUNT_PATH}>{m['linkedAccount.addAgain']()}</a>
        </Button>
      </div>
    );
  if (disconnected) {
    const signIn = SIGN_IN[usage.account];
    return usage.receivedLimit !== undefined && usage.received > usage.receivedLimit ? (
      <p className="text-muted-foreground text-[13px]">
        {m['linkedAccount.receivedLimit']({
          count: number.format(usage.receivedLimit),
          date: reset.month,
        })}
      </p>
    ) : (
      <div className="flex flex-col items-start gap-3">
        <p className="text-muted-foreground text-[13px]">
          {m['linkedAccount.signInAgainHow']({ signIn })}
        </p>
        <Button
          className="h-8 rounded-lg px-3 text-[13px]"
          disabled={link.isPending}
          onClick={() => link.start({ account: usage.account, connectionId })}
        >
          {m['linkedAccount.signInAgain']()}
        </Button>
      </div>
    );
  }
  const month = formatDateTime(Date.now(), { month: 'long', timeZone: 'UTC' });
  const [monthFull, dayFull] = [
    usage.sentThisMonth >= usage.monthlyLimit,
    usage.sentToday >= usage.dailyLimit,
  ];
  return (
    <div className="flex flex-col gap-3 text-[13px]">
      {usage.addOn && offer?.ending && (
        <p className="text-muted-foreground">{endingText(offer.canBuy)}</p>
      )}
      {(monthFull || dayFull) && (
        <p className="text-muted-foreground">
          {monthFull
            ? m['linkedAccount.pausedMonth']({ date: reset.month })
            : m['linkedAccount.pausedDay']({ time: reset.day })}
        </p>
      )}
      <div className="grid gap-4 sm:grid-cols-2 sm:gap-8">
        <UsageMeter
          label={m['sending.sentIn']({ month })}
          aria={m['sending.sentIn']({ month })}
          used={usage.sentThisMonth}
          limit={usage.monthlyLimit}
          note={m['linkedAccount.monthNote']({ received, date: reset.month })}
        />
        <UsageMeter
          label={m['sending.sentToday']()}
          aria={m['sending.sentToday']()}
          used={usage.sentToday}
          limit={usage.dailyLimit}
          note={m['linkedAccount.dayNote']({ time: reset.day })}
        />
      </div>
    </div>
  );
}
