import {
  DomainSetupOverlay,
  useDomainSetup,
} from '@/components/connection/cloudflare-mailbox-form';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { localPartOf } from '@zero/server/schemas';
import { useSettings } from '@/hooks/use-settings';
import { formatDateTime } from '@/lib/timezones';
import { Button } from '@/components/ui/button';
import { useSession } from '@/lib/auth-client';
import { rowList } from '@/lib/row-styles';
import { m } from '@/paraglide/messages';
import { Check } from 'lucide-react';

/**
 * The domain still connecting: the mailbox opened at sign-up, else the latest domain setup with
 * no mailbox yet (any mail type), whose first mailbox takes the user's own name. Null if none.
 */
function usePendingDomain() {
  const trpc = useTRPC();
  const { data: settings } = useSettings();
  const { data: session } = useSession();
  const state = settings?.settings.onboarding;
  const domain = state?.pending ? state.domain : undefined;
  const { data: status } = useQuery({
    ...trpc.connections.cloudflare.domainStatus.queryOptions({ domain: domain ?? '' }),
    enabled: !!domain,
  });
  const { data: setup } = useQuery(trpc.connections.cloudflare.pendingSetup.queryOptions());
  if (domain && state?.localPart && status && status.state !== 'live')
    return { domain, address: `${state.localPart}@${domain}`, since: status.since };
  if (!setup || !session) return null;
  return {
    domain: setup.domain,
    address: `${localPartOf(session.user.email)}@${setup.domain}`,
    since: setup.since,
  };
}

/** "Waiting for domain" on the pending mailbox's row in Settings › Connections. */
export function WaitingBadge({ email }: { email: string }) {
  const pending = usePendingDomain();
  if (pending?.address !== email.toLowerCase()) return null;
  return (
    <span className="bg-warning-subtle text-warning shrink-0 whitespace-nowrap rounded-md px-1.5 py-0.5 text-[11px]">
      {m['gettingStarted.waitingBadge']()}
    </span>
  );
}

const step = (done: boolean | 'now') =>
  done === true ? (
    <span
      aria-hidden="true"
      className="bg-primary text-primary-foreground flex size-[18px] shrink-0 items-center justify-center rounded-full"
    >
      <Check className="size-3" />
    </span>
  ) : done === 'now' ? (
    <span
      aria-hidden="true"
      className="border-warning flex size-[18px] shrink-0 items-center justify-center rounded-full border-[1.5px]"
    >
      <span className="bg-warning size-2 rounded-full" />
    </span>
  ) : (
    <span
      aria-hidden="true"
      className="border-muted-foreground/60 flex size-[18px] shrink-0 rounded-full border-[1.5px]"
    />
  );

/** Where the domain is in its setup, under the mailbox list, while it still connects. */
export function DomainWait() {
  const pending = usePendingDomain();
  const { data: session } = useSession();
  const setup = useDomainSetup();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  if (!pending) return null;
  // Live now, and its mailbox opened: this section and the mailbox list read again.
  const done = () => {
    setup.close();
    void queryClient.invalidateQueries(trpc.connections.pathFilter());
  };

  const rows = [
    {
      done: true as const,
      title: m['gettingStarted.waitAdded'](),
      detail:
        pending.since &&
        formatDateTime(pending.since, {
          weekday: 'long',
          hour: 'numeric',
          minute: '2-digit',
        }),
    },
    {
      done: 'now' as const,
      title: m['gettingStarted.waitDns'](),
      detail: m['gettingStarted.waitDnsHint'](),
    },
    {
      done: false,
      title: m['gettingStarted.waitLive'](),
      detail: m['gettingStarted.waitLiveHint']({ address: pending.address }),
    },
  ];

  return (
    <section className="space-y-3">
      <div className="space-y-1">
        <h2 className="text-[15px] font-semibold leading-none">{pending.domain}</h2>
        <p className="text-muted-foreground text-[13px] leading-snug">
          {m['gettingStarted.waitChecks']()}
        </p>
      </div>
      <ol className={rowList}>
        {rows.map((row) => (
          <li key={row.title} className="flex items-start gap-3 px-4 py-3">
            {step(row.done)}
            <div className="min-w-0 flex-1 space-y-0.5">
              <span
                className={
                  row.done === false
                    ? 'text-muted-foreground text-sm font-medium leading-snug'
                    : 'text-sm font-medium leading-snug'
                }
              >
                {row.title}
              </span>
              {row.detail && (
                <p className="text-muted-foreground text-[13px] leading-snug">{row.detail}</p>
              )}
            </div>
          </li>
        ))}
      </ol>
      <div className={rowList}>
        <div className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <span className="text-sm font-medium leading-snug">
              {m['gettingStarted.webPerson']()}
            </span>
            <p className="text-muted-foreground text-[13px] leading-snug">
              {m['gettingStarted.webPersonHint']()}
            </p>
          </div>
          <Button
            variant="secondary"
            className="h-8 shrink-0 rounded-lg px-3 text-[13px]"
            disabled={setup.opening}
            onClick={() => void setup.open()}
          >
            {m['gettingStarted.openSetup']()}
          </Button>
        </div>
        <div className="flex items-center gap-3 px-4 py-3">
          <div className="min-w-0 flex-1 space-y-0.5">
            <span className="text-sm font-medium leading-snug">
              {m['gettingStarted.whenLive']()}
            </span>
            <p className="text-muted-foreground text-[13px] leading-snug">
              {m['gettingStarted.whenLiveHint']({ email: session?.user.email ?? '' })}
            </p>
          </div>
        </div>
      </div>
      {setup.url && <DomainSetupOverlay url={setup.url} onClose={setup.close} onDone={done} />}
    </section>
  );
}
