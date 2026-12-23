import { mailTypeText, planName } from '@/lib/catalog-text';
import { LoadFailed } from '@/components/ui/load-failed';
import type { inferRouterOutputs } from '@trpc/server';
import { Check, Mail, Megaphone } from 'lucide-react';
import { useTRPC } from '@/providers/query-provider';
import type { AppRouter } from '@zero/server/trpc';
import { useQuery } from '@tanstack/react-query';
import { formatPrice } from '@/lib/format-price';
import { primaryButton } from '@/lib/row-styles';
import { m } from '@/paraglide/messages';
import { Button } from '../ui/button';
import { cn } from '@/lib/utils';
import { useState } from 'react';

type Step = NonNullable<inferRouterOutputs<AppRouter>['mailTypes']['list'][number]['step']>;

const icons = { mail: Mail, megaphone: Megaphone };
const number = new Intl.NumberFormat();
const priceOf = (price: { amount: number; currency: string }) =>
  price.amount === 0
    ? m['pages.settings.connections.mailType.free']()
    : m['pages.settings.connections.mailType.perMonth']({ price: formatPrice(price) });

/**
 * Signup step "What kind of email will you send?". Cards come from the server's mail type list,
 * with each plan's price and limits. A type the server gives no mailbox step shows for
 * information only.
 */
export function MailTypeStep({
  onContinue,
  stacked = false,
}: {
  /** Opens the mailbox step of the first chosen type that has one; `steps` are all chosen ones. */
  onContinue: (step: Step, steps: Step[]) => void;
  /** Full-screen sign-up: the note above a full-width Continue. */
  stacked?: boolean;
}) {
  const trpc = useTRPC();
  const {
    data: types,
    isLoadingError,
    error,
    refetch,
  } = useQuery(trpc.mailTypes.list.queryOptions());
  const [picked, setPicked] = useState<string[] | null>(null);
  if (isLoadingError) return <LoadFailed error={error} onRetry={refetch} />;
  if (!types) return null;

  // The free type is preselected and enough on its own.
  const chosen = picked ?? types.filter((type) => type.plan.price.amount === 0).map((t) => t.id);
  const toggle = (id: string) =>
    setPicked(chosen.includes(id) ? chosen.filter((p) => p !== id) : [...chosen, id]);
  const isChosen = (type: { id: string }) => chosen.includes(type.id);
  const paid = types.filter((type) => isChosen(type) && type.plan.price.amount > 0);
  const free = types.filter((type) => isChosen(type) && type.plan.price.amount === 0);
  const addable = (type: { step: Step | null }) => type.step !== null;
  const unavailable = types.filter((type) => isChosen(type) && !addable(type));
  const addLater = types.filter((type) => !isChosen(type) && addable(type));
  const next = types.find((type) => isChosen(type) && addable(type));

  return (
    <div className="mt-2 flex flex-col gap-5 text-[13px]">
      <div className="grid gap-3 sm:grid-cols-2">
        {types.map((type) => {
          const on = isChosen(type);
          const Icon = icons[type.icon];
          const text = mailTypeText(type.id);
          const facts = [
            [
              m['pages.settings.connections.mailType.sending'](),
              m['pages.settings.connections.mailType.sendingLimits']({
                daily: number.format(type.plan.daily),
                monthly: number.format(type.plan.monthly),
              }),
            ],
            [m['pages.settings.connections.mailType.sendsFrom'](), text.sendsFrom],
            text.notFor ? [m['pages.settings.connections.mailType.notFor'](), text.notFor] : null,
            type.unsubscribeLink
              ? [
                  m['pages.settings.connections.mailType.everyEmail'](),
                  m['pages.settings.connections.mailType.unsubscribeLink'](),
                ]
              : null,
          ].filter((fact): fact is string[] => !!fact);
          return (
            <button
              key={type.id}
              type="button"
              aria-pressed={on}
              onClick={() => toggle(type.id)}
              className={cn(
                'flex flex-col gap-3.5 rounded-xl border p-4 text-left',
                on ? 'border-primary bg-primary/[0.06]' : 'bg-muted/40',
              )}
            >
              <span className="flex w-full items-center justify-between">
                <span className="flex items-center gap-2.5">
                  <span
                    aria-hidden
                    className="bg-muted flex size-8 items-center justify-center rounded-lg"
                  >
                    <Icon className="size-4" />
                  </span>
                  <span className="text-[15px] font-semibold">{text.label}</span>
                  <span className="bg-muted shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px]">
                    {priceOf(type.plan.price)}
                  </span>
                </span>
                <span
                  aria-hidden
                  className={cn(
                    'flex size-[18px] items-center justify-center rounded-full',
                    on
                      ? 'bg-primary text-primary-foreground'
                      : 'border-muted-foreground/60 border-[1.5px]',
                  )}
                >
                  {on && <Check className="size-2.5" strokeWidth={3.5} />}
                </span>
              </span>
              <span className="text-muted-foreground min-h-[38px] leading-[19px]">
                {text.blurb}
              </span>
              <span className="flex w-full flex-col gap-2 border-t pt-3">
                <span className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    {m['pages.settings.connections.mailType.inboxDelivery']()}
                  </span>
                  <span className="flex items-center gap-2">
                    <span
                      role="img"
                      aria-label={m['pages.settings.connections.mailType.deliveryLabel']({
                        label: text.delivery,
                        tier: type.delivery,
                      })}
                      className="flex gap-[3px]"
                    >
                      {[1, 2, 3, 4, 5].map((i) => (
                        <span
                          key={i}
                          className={cn(
                            'h-1.5 w-3 rounded-sm',
                            i <= type.delivery ? 'bg-primary' : 'bg-muted-foreground/30',
                          )}
                        />
                      ))}
                    </span>
                    <span className="min-w-8 text-right">{text.delivery}</span>
                  </span>
                </span>
                {facts.map(([k, v]) => (
                  <span key={k} className="flex justify-between gap-3">
                    <span className="text-muted-foreground">{k}</span>
                    <span className="text-right">{v}</span>
                  </span>
                ))}
              </span>
            </button>
          );
        })}
      </div>

      {unavailable.map((type) => (
        <p key={type.id} className="text-muted-foreground m-0 text-xs">
          {m['pages.settings.connections.mailType.notAvailable']({
            label: mailTypeText(type.id).label,
          })}
        </p>
      ))}

      <p className="text-muted-foreground bg-muted/40 m-0 rounded-lg px-3.5 py-3 leading-[19px]">
        {m['pages.settings.connections.mailType.tieBreaker']()}
      </p>

      <div className={cn('flex gap-3', stacked ? 'flex-col' : 'items-center justify-between')}>
        <span className="text-muted-foreground">
          {paid.length
            ? [
                ...paid.map((t) =>
                  m['pages.settings.connections.mailType.adds']({
                    plan: planName(t.plan.id),
                    price: priceOf(t.plan.price),
                  }),
                ),
                ...free.map((t) =>
                  m['pages.settings.connections.mailType.staysFree']({
                    label: mailTypeText(t.id).label,
                  }),
                ),
              ].join(' ')
            : addLater.length > 0 &&
              m['pages.settings.connections.mailType.addLater']({
                labels: addLater.map((t) => mailTypeText(t.id).label).join(', '),
              })}
        </span>
        <Button
          type="button"
          className={cn(stacked && primaryButton)}
          // Continue opens a mailbox step, so it needs a type that has one.
          disabled={!next}
          onClick={() =>
            next?.step &&
            onContinue(
              next.step,
              types.flatMap((type) => (isChosen(type) && type.step ? [type.step] : [])),
            )
          }
        >
          {next
            ? m['pages.settings.connections.mailType.continue']()
            : m['pages.settings.connections.mailType.pickOne']()}
        </Button>
      </div>
    </div>
  );
}
