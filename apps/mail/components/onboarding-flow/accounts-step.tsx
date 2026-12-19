import { iconTile, rowList } from '@/lib/row-styles';
import { primaryButton } from '@/lib/row-styles';
import { emailProviders } from '@/lib/constants';
import { Button } from '@/components/ui/button';
import { authClient } from '@/lib/auth-client';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { Shell } from './shell';

/** Optional: Gmail or Outlook beside the new address, through the existing account link. */
export function AccountsStep({ state, oauthProviders, nav, next }: StepProps) {
  const offered = emailProviders.filter((provider) => oauthProviders.includes(provider.providerId));
  const address = state.localPart && state.domain ? `${state.localPart}@${state.domain}` : '';
  return (
    <Shell
      {...nav}
      onLater={() => void next()}
      laterLabel={m['signup.skip']()}
      width={560}
      title={m['signup.accounts.title']()}
      description={
        address
          ? m['signup.accounts.descriptionWith']({ address })
          : m['signup.accounts.description']()
      }
    >
      <div className={rowList}>
        {offered.map((provider) => (
          <div key={provider.providerId} className="flex items-center gap-3 px-4 py-3">
            <div className={iconTile}>
              <provider.icon />
            </div>
            <div className="min-w-0 flex-1 space-y-0.5">
              <span className="text-sm font-medium leading-snug">{provider.name}</span>
              <p className="text-muted-foreground text-[13px] leading-snug">{provider.hint}</p>
            </div>
            <Button
              type="button"
              className="h-8 rounded-lg px-3 text-[13px]"
              // Back here after the sign-in page; the flow resumes on this step.
              onClick={() =>
                authClient.linkSocial({
                  provider: provider.providerId,
                  callbackURL: `${window.location.origin}/onboarding`,
                })
              }
            >
              {m['signup.accounts.connect']()}
            </Button>
          </div>
        ))}
      </div>
      <p className="text-muted-foreground text-[13px] leading-snug">
        {m['signup.accounts.note']()}
      </p>
      <Button type="button" className={primaryButton} onClick={() => void next()}>
        {m['signup.continue']()}
      </Button>
    </Shell>
  );
}
