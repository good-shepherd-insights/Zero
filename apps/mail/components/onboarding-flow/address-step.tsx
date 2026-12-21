import {
  DomainSetupOverlay,
  useDomainSetup,
} from '@/components/connection/cloudflare-mailbox-form';
import { signupButton, segmentGroup, segmentItem } from '@/lib/row-styles';
import { useTRPC } from '@/providers/query-provider';
import { Checkbox } from '@/components/ui/checkbox';
import { localPartOf } from '@zero/server/schemas';
import { useQuery } from '@tanstack/react-query';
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
 * A domain that gets its mail elsewhere is switched only after the owner confirms, and only where
 * the setup provider can switch it (options.switchesMail); otherwise Connect stays off.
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
  const trpc = useTRPC();
  const { data: mail } = useQuery(trpc.onboarding.mailCheck.queryOptions({ domain }));
  const { data: options } = useQuery(trpc.connections.cloudflare.options.queryOptions());
  const [switchMail, setSwitchMail] = useState(false);
  const elsewhere = mail?.provider;
  const canSwitch = !!elsewhere && !!options?.switchesMail;
  const blocked = !mail || !options || (!!elsewhere && !(canSwitch && switchMail));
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
          await setup.open(canSwitch && switchMail ? { switchMail: true } : undefined);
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
        <div className={cn(segmentGroup, 'shrink-0 flex-wrap self-start')}>
          {suggestions.map((suggestion) => (
            <button
              key={suggestion}
              type="button"
              aria-pressed={localPart === suggestion}
              onClick={() => setLocalPart(suggestion)}
              className={segmentItem(localPart === suggestion)}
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
        {elsewhere && (
          <div
            role="alert"
            className="border-warning/40 m-0 flex flex-col gap-3 rounded-lg border px-3.5 py-3 text-[13px] leading-[19px]"
          >
            <p className="m-0">
              {canSwitch
                ? m['signup.address.switchWarning']({ domain, provider: elsewhere })
                : m['signup.address.mailElsewhere']({ domain, provider: elsewhere })}
            </p>
            {canSwitch && (
              <label className="flex items-center gap-2 font-medium">
                <Checkbox
                  checked={switchMail}
                  onCheckedChange={(checked) => setSwitchMail(checked === true)}
                />
                {m['signup.address.switchConfirm']()}
              </label>
            )}
          </div>
        )}
        {(!elsewhere || canSwitch) && (
          <Button
            type="submit"
            className={signupButton}
            disabled={setup.opening || !localPart.trim() || blocked}
          >
            {m['signup.address.connect']({ domain })}
          </Button>
        )}
      </form>
      {setup.url && <DomainSetupOverlay url={setup.url} onClose={done} onDone={done} />}
    </Shell>
  );
}
