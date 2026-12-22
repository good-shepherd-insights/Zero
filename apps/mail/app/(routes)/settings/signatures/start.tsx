import {
  field,
  primaryButton,
  SettingsGroup,
  SettingsRow,
} from '@/components/settings/settings-ui';
import { signatureHtml, signatureLines } from '@zero/server/signature';
import type { UserSettings } from '@zero/server/schemas';
import { Switch } from '@/components/ui/switch';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import { Preview } from './preview';
import { cn } from '@/lib/utils';
import { useState } from 'react';

const FIELDS = {
  name: m['pages.settings.signatures.startName'],
  title: m['pages.settings.signatures.startTitle'],
  business: m['pages.settings.signatures.startBusiness'],
  phone: m['signup.learned.phone'],
  website: m['pages.settings.signatures.startWebsite'],
  address: m['signup.learned.address'],
};

/** Someone's first signature, made from what they told us at sign-up. */
export function Start({
  name,
  from,
  onboarding,
  organization,
  onUse,
  onBlank,
}: {
  name: string;
  from: string;
  onboarding: UserSettings['onboarding'];
  /** The organization's signature, shown under theirs. */
  organization?: string | null;
  onUse: (html: string) => void;
  onBlank: () => void;
}) {
  const known = onboarding?.business;
  const [values, setValues] = useState({
    name,
    title: known?.title ?? '',
    business: known?.name ?? '',
    phone: known?.phone ?? '',
    website: onboarding?.website ?? '',
    address: known?.address ?? '',
  });
  const foundLogo = onboarding?.found?.logo;
  const [withLogo, setWithLogo] = useState(!!foundLogo);
  const html = signatureHtml({
    lines: signatureLines(values),
    logo: withLogo ? foundLogo : undefined,
  });

  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_380px]">
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          onUse(html);
        }}
      >
        <div className="grid gap-x-4 gap-y-3.5 sm:grid-cols-2">
          {(Object.keys(FIELDS) as (keyof typeof FIELDS)[]).map((key) => (
            <div key={key} className="space-y-1.5">
              <Label htmlFor={`signature-${key}`} className="text-[13px]">
                {FIELDS[key]()}
              </Label>
              <Input
                id={`signature-${key}`}
                value={values[key]}
                maxLength={200}
                onChange={(event) => setValues({ ...values, [key]: event.target.value })}
                className={cn(field, 'h-11 md:h-8')}
              />
            </div>
          ))}
        </div>
        {foundLogo && (
          <SettingsGroup>
            <SettingsRow
              title={m['pages.settings.signatures.startLogo']()}
              description={m['pages.settings.signatures.startLogoHint']()}
            >
              <Switch
                checked={withLogo}
                onCheckedChange={setWithLogo}
                aria-label={m['pages.settings.signatures.startLogo']()}
              />
            </SettingsRow>
          </SettingsGroup>
        )}
        <p className="text-muted-foreground text-[13px]">
          {m['pages.settings.signatures.startHint']()}
        </p>
        <div className="flex flex-wrap gap-2">
          <Button
            type="submit"
            disabled={!html}
            className={cn(primaryButton, 'max-md:h-11 max-md:flex-1')}
          >
            {m['pages.settings.signatures.startUse']()}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={onBlank}
            className={cn(primaryButton, 'max-md:h-11 max-md:flex-1')}
          >
            {m['pages.settings.signatures.startBlank']()}
          </Button>
        </div>
      </form>
      <Preview from={from} html={[html, organization]} />
    </div>
  );
}
