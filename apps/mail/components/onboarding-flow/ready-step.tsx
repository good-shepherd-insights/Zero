import { useMutation, useQuery } from '@tanstack/react-query';
import { rowList, signupButton } from '@/lib/row-styles';
import { useTRPC } from '@/providers/query-provider';
import { Button } from '@/components/ui/button';
import { errorText } from '@/lib/error-text';
import { addressDomain } from './domain-of';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { Check } from 'lucide-react';
import { useState } from 'react';
import { Shell } from './shell';
import { toast } from 'sonner';

const number = new Intl.NumberFormat();

/** What was set up, and whether the address works yet or waits for the domain. */
export function ReadyStep({ state, settings, user, nav: { current, total }, finish }: StepProps) {
  const trpc = useTRPC();
  const domain = addressDomain(state);
  const { data: status, isLoading: checking } = useQuery({
    ...trpc.connections.cloudflare.domainStatus.queryOptions({ domain: domain ?? '' }),
    enabled: !!domain,
  });
  const { data: types } = useQuery(trpc.mailTypes.list.queryOptions());
  const free = types?.find((type) => type.plan.price.amount === 0);
  const openPending = useMutation(trpc.connections.cloudflare.openPending.mutationOptions());
  const [pending, setPending] = useState(false);
  const live = status?.state === 'live';
  const address = state.localPart && domain ? `${state.localPart}@${domain}` : null;
  const first = user.name.split(' ')[0] ?? user.name;

  const rows = [
    address && [m['signup.ready.address'](), address],
    [
      m['signup.ai.agents'](),
      settings.ai.disabled ? m['signup.ready.off']() : m['signup.ready.on'](),
    ],
    free && [
      m['pages.settings.connections.mailType.sending'](),
      m['signup.ready.sending']({
        daily: number.format(free.plan.daily),
        monthly: number.format(free.plan.monthly),
      }),
    ],
    domain && !live && [domain, m['signup.ready.waiting'](), 'waiting'],
  ].filter((row): row is string[] => !!row);

  return (
    // The last screen: nothing to go back to or finish later.
    <Shell
      current={current}
      total={total}
      width={560}
      title={
        live || !domain
          ? m['signup.ready.title']({ name: first })
          : m['signup.ready.titlePending']()
      }
      description={
        live || !domain
          ? m['signup.ready.description']()
          : address
            ? m['signup.ready.descriptionPending']({ address, domain })
            : m['signup.ready.descriptionPendingNoAddress']({ domain })
      }
    >
      <div className={rowList}>
        {rows.map(([label, value, waiting]) => (
          <div key={label} className="flex items-center gap-3 px-4 py-3">
            {waiting ? (
              // Not done yet: an amber ring, as in the approved frame.
              <span
                aria-hidden="true"
                className="border-warning flex size-[18px] rounded-full border-[1.5px]"
              />
            ) : (
              <span
                aria-hidden="true"
                className="bg-highlight text-highlight-foreground flex size-[18px] items-center justify-center rounded-full"
              >
                <Check className="size-3" />
              </span>
            )}
            <span className="flex-1 text-sm font-medium leading-snug">{label}</span>
            <span className="text-muted-foreground text-[13px] leading-snug">{value}</span>
          </div>
        ))}
      </div>
      <Button
        type="button"
        className={signupButton}
        // Until the domain's state is known, Continue can't tell open from wait.
        disabled={pending || checking}
        onClick={async () => {
          setPending(true);
          try {
            // The domain still connects: open the address now, with practice mail to look around.
            if (domain && !live && state.localPart) {
              await openPending.mutateAsync({
                localPart: state.localPart,
                domain,
                name: state.displayName || undefined,
                business: {
                  name: state.business?.name,
                  about: state.business?.about,
                  address: state.business?.address,
                },
              });
              await finish({ pending: true });
            } else await finish();
          } catch (error) {
            toast.error(errorText(error, m['hostedMailbox.setupFailed']()));
          } finally {
            setPending(false);
          }
        }}
      >
        {live || !domain ? m['signup.ready.open']() : m['signup.ready.lookAround']()}
      </Button>
      <p className="text-muted-foreground/60 text-center text-xs">{m['signup.ready.team']()}</p>
    </Shell>
  );
}
