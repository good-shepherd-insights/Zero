import { DomainSetupOverlay, useDomainSetup } from './cloudflare-mailbox-form';
import { LoadFailed } from '@/components/ui/load-failed';
import { useTRPC } from '@/providers/query-provider';
import { useQuery } from '@tanstack/react-query';
import { m } from '@/paraglide/messages';
import { Button } from '../ui/button';
import { useEffect } from 'react';

const number = new Intl.NumberFormat();

/**
 * Outreach mail on a domain the customer brings through connect (the mail type whose signup
 * step is `domain-connect`); the server opens the first address once the domain is live.
 */
export function OutreachMailboxForm({
  onDone,
  onBack,
  onSetupOpenChange,
}: {
  onDone?: () => void;
  onBack?: () => void;
  /** The domain setup overlay opened or closed, so the dialog holding this form can step aside. */
  onSetupOpenChange?: (open: boolean) => void;
}) {
  const trpc = useTRPC();
  const {
    data: types,
    isLoadingError,
    error,
    refetch,
  } = useQuery(trpc.mailTypes.list.queryOptions());
  const type = types?.find((t) => t.step === 'domain-connect');
  const setup = useDomainSetup(type?.id);
  useEffect(() => onSetupOpenChange?.(!!setup.url), [setup.url, onSetupOpenChange]);

  return (
    <div className="mt-4 flex flex-col gap-3 text-[13px]">
      {isLoadingError && <LoadFailed error={error} onRetry={refetch} />}
      {type && (
        <div className="flex flex-col gap-2">
          <span className="flex justify-between gap-3">
            <span className="text-muted-foreground">
              {m['pages.settings.connections.mailType.sending']()}
            </span>
            <span className="text-right">
              {m['pages.settings.connections.mailType.sendingLimits']({
                daily: number.format(type.plan.daily),
                monthly: number.format(type.plan.monthly),
              })}
            </span>
          </span>
          {type.unsubscribeLink && (
            <span className="flex justify-between gap-3">
              <span className="text-muted-foreground">
                {m['pages.settings.connections.mailType.everyEmail']()}
              </span>
              <span className="text-right">
                {m['pages.settings.connections.mailType.unsubscribeLink']()}
              </span>
            </span>
          )}
        </div>
      )}
      <div className="flex justify-between gap-2">
        {onBack && (
          <Button type="button" variant="ghost" onClick={onBack}>
            {m['hostedMailbox.back']()}
          </Button>
        )}
        <Button type="button" onClick={setup.open} disabled={!type || setup.opening}>
          {m['hostedMailbox.connectDomain']()}
        </Button>
      </div>
      {setup.url && <DomainSetupOverlay url={setup.url} onClose={setup.close} onDone={onDone} />}
    </div>
  );
}
