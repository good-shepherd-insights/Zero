import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Shell, primaryButton } from './shell';
import { rowList } from '@/lib/row-styles';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { Check } from 'lucide-react';
import { useState } from 'react';

const number = new Intl.NumberFormat('en-US');

/** What was set up, and whether the address works yet or waits for the domain. */
export function ReadyStep({ state, settings, user, nav, finish }: StepProps) {
  const trpc = useTRPC();
  const domain = state.domain;
  const { data: status } = useQuery({
    ...trpc.connections.cloudflare.domainStatus.queryOptions({ domain: domain ?? '' }),
    enabled: !!domain,
  });
  const { data: types } = useQuery(trpc.mailTypes.list.queryOptions());
  const free = types?.find((type) => type.plan.price.amount === 0);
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
  ].filter((row): row is string[] => !!row);
  const waiting = domain && !live ? [domain, m['signup.ready.waiting']()] : null;

  return (
    <Shell
      {...nav}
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
        {rows.map(([label, value]) => (
          <div key={label} className="flex items-center gap-3 px-4 py-3">
            <span
              aria-hidden="true"
              className="flex size-[18px] items-center justify-center rounded-full bg-[#006FFE] text-white"
            >
              <Check className="size-3" />
            </span>
            <span className="flex-1 text-sm font-medium leading-snug">{label}</span>
            <span className="text-muted-foreground text-[13px] leading-snug">{value}</span>
          </div>
        ))}
        {waiting && (
          <div className="flex items-center gap-3 px-4 py-3">
            <span aria-hidden="true" className="flex size-[18px] items-center justify-center">
              <span className="size-2 animate-pulse rounded-full bg-amber-400" />
            </span>
            <span className="flex-1 text-sm font-medium leading-snug">{waiting[0]}</span>
            <span className="text-muted-foreground text-[13px] leading-snug">{waiting[1]}</span>
          </div>
        )}
      </div>
      <Button
        type="button"
        className={primaryButton}
        disabled={pending}
        onClick={() => {
          setPending(true);
          void finish().finally(() => setPending(false));
        }}
      >
        {live || !domain ? m['signup.ready.open']() : m['signup.ready.lookAround']()}
      </Button>
      <p className="text-center text-xs text-[#B7B7B7]/60">{m['signup.ready.team']()}</p>
    </Shell>
  );
}
