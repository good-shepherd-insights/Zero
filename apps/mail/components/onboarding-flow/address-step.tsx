import {
  DomainSetupOverlay,
  useDomainSetup,
} from '@/components/connection/cloudflare-mailbox-form';
import { useTRPC } from '@/providers/query-provider';
import { Checkbox } from '@/components/ui/checkbox';
import { localPartOf } from '@zero/server/schemas';
import { useQuery } from '@tanstack/react-query';
import { primaryButton } from '@/lib/row-styles';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCallback, useState } from 'react';
import { m } from '@/paraglide/messages';
import { Field } from './business-steps';
import type { StepProps } from './flow';
import { cn } from '@/lib/utils';
import { Shell } from './shell';

/**
 * Picks the address on the business's own domain, then opens the domain setup as it is. The
 * setup never takes the domain from us, so nobody can start it for a domain they don't control.
 */
export function AddressStep({ state, config, user, nav, next, save }: StepProps) {
  const domain = state.domain!;
  const setup = useDomainSetup();
  const own = localPartOf(user.email);
  const suggestions = [...new Set([own, ...config.addressSuggestions])];
  const [localPart, setLocalPart] = useState(state.localPart ?? own);
  const [displayName, setDisplayName] = useState(
    state.displayName ?? [user.name, state.business?.name].filter(Boolean).join(', '),
  );
  // Connect closing or finishing both move on: the mailbox opens when the domain goes live.
  // Mail that arrives elsewhere now stops when the domain moves: it waits for an explicit yes.
  const trpc = useTRPC();
  const { data: mail } = useQuery(trpc.onboarding.mailCheck.queryOptions({ domain }));
  const [switchOk, setSwitchOk] = useState(false);
  const blocked = !mail || (!!mail.provider && !switchOk);
  const { close } = setup;
  const done = useCallback(() => {
    close();
    void next();
  }, [close, next]);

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
          if (blocked) return;
          try {
            await save({
              localPart: localPart.trim().toLowerCase(),
              displayName: displayName.trim(),
            });
          } catch {
            return; // save already said why
          }
          await setup.open();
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
        {mail?.provider && (
          <div
            role="alert"
            className="flex flex-col gap-2.5 rounded-lg border border-amber-500/40 px-3.5 py-3 text-[13px] leading-[19px]"
          >
            <p className="m-0">
              {config.switchMail.warning
                .replaceAll('{domain}', domain)
                .replaceAll('{provider}', mail.provider)}
            </p>
            <label className="flex items-center gap-2 font-medium">
              <Checkbox checked={switchOk} onCheckedChange={(on) => setSwitchOk(on === true)} />
              {config.switchMail.confirm}
            </label>
          </div>
        )}
        <Button
          type="submit"
          className={primaryButton}
          disabled={setup.opening || !localPart.trim() || blocked}
        >
          {m['signup.address.connect']({ domain })}
        </Button>
      </form>
      {setup.url && <DomainSetupOverlay url={setup.url} onClose={done} onDone={done} />}
    </Shell>
  );
}
