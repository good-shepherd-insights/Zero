import { DomainSetupOverlay } from '@/components/connection/cloudflare-mailbox-form';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { localPartOf } from '@zero/server/schemas';
import { primaryButton } from '@/lib/row-styles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCallback, useState } from 'react';
import { errorText } from '@/lib/error-text';
import { m } from '@/paraglide/messages';
import { Field } from './business-steps';
import type { StepProps } from './flow';
import { cn } from '@/lib/utils';
import { Shell } from './shell';
import { toast } from 'sonner';

/**
 * Picks the address on the business's own domain, then opens the domain setup as it is. The
 * setup never takes the domain from us, so nobody can start it for a domain they don't control.
 */
export function AddressStep({ state, config, user, nav, next, save }: StepProps) {
  const trpc = useTRPC();
  const domain = state.domain!;
  const { data: options } = useQuery(trpc.connections.cloudflare.options.queryOptions());
  const connect = useMutation(trpc.connections.cloudflare.connectDomain.mutationOptions());
  const own = localPartOf(user.email);
  const suggestions = [...new Set([own, ...config.addressSuggestions])];
  const [localPart, setLocalPart] = useState(state.localPart ?? own);
  const [displayName, setDisplayName] = useState(
    state.displayName ?? [user.name, state.business?.name].filter(Boolean).join(', '),
  );
  const [setupUrl, setSetupUrl] = useState<string | null>(null);
  // Connect closing or finishing both move on: the mailbox opens when the domain goes live.
  const done = useCallback(() => {
    setSetupUrl(null);
    void next();
  }, [next]);

  return (
    <Shell
      {...nav}
      width={560}
      title={m['signup.address.title']()}
      description={m['signup.address.description']()}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={async (event) => {
          event.preventDefault();
          try {
            await save({
              localPart: localPart.trim().toLowerCase(),
              displayName: displayName.trim(),
            });
            const url = new URL((await connect.mutateAsync()).setupUrl);
            // Only the configured setup site may be framed.
            if (url.protocol === 'https:' && url.origin === options?.domainSetupOrigin)
              setSetupUrl(url.href);
            else toast.error(m['hostedMailbox.unexpectedSetupAddress']());
          } catch (error) {
            toast.error(errorText(error, m['hostedMailbox.setupFailed']()));
          }
        }}
      >
        <div className="flex items-center gap-2">
          <Input
            value={localPart}
            onChange={(event) => setLocalPart(event.target.value)}
            aria-label={m['hostedMailbox.address']()}
            className="min-w-0 flex-1"
            required
          />
          <span className="text-muted-foreground shrink-0 text-sm">@{domain}</span>
        </div>
        <div className="bg-muted flex shrink-0 flex-wrap items-center gap-0.5 self-start rounded-lg p-0.5 dark:bg-[#202020]">
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              aria-pressed={localPart === suggestion}
              onClick={() => setLocalPart(suggestion)}
              className={cn(
                'flex h-7 items-center rounded-md px-2.5 text-[13px] transition-colors',
                localPart === suggestion
                  ? 'text-foreground shadow-xs bg-white dark:bg-[#313131]'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {suggestion}@
            </button>
          ))}
        </div>
        <Field label={m['signup.address.name']()} hint={m['signup.address.nameHint']()}>
          <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} />
        </Field>
        <p className="text-muted-foreground bg-muted/40 m-0 rounded-lg px-3.5 py-3 text-[13px] leading-[19px]">
          {m['signup.address.connectNote']({ domain })}
        </p>
        <Button
          type="submit"
          className={primaryButton}
          disabled={connect.isPending || !localPart.trim()}
        >
          {m['signup.address.connect']({ domain })}
        </Button>
      </form>
      {setupUrl && <DomainSetupOverlay url={setupUrl} onClose={done} onDone={done} />}
    </Shell>
  );
}
