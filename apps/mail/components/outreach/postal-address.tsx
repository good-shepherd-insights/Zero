import {
  SettingsGroup,
  field,
  primaryButton,
  rowDescription,
  rowTitle,
} from '@/components/settings/settings-ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTRPC } from '@/providers/query-provider';
import { useSettings } from '@/hooks/use-settings';
import type { Outputs } from '@zero/server/trpc';
import { SectionFailed } from './section-failed';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { m } from '@/paraglide/messages';
import { useId, useState } from 'react';
import { cn } from '@/lib/utils';
import { act } from './act';

/** Settings › Sending: the business's postal address, for a mailbox that sends marketing email. */
export function PostalAddress() {
  const trpc = useTRPC();
  const query = useQuery(trpc.sending.postalAddress.queryOptions());
  const { data: settings } = useSettings();
  if (query.isLoadingError)
    return <SectionFailed title={m['sending.postalTitle']()} query={query} />;
  const postal = query.data;
  if (!postal || !settings) return null;
  return (
    <PostalAddressForm
      postal={postal}
      fromWebsite={settings.settings.onboarding?.business?.address?.trim()}
    />
  );
}

function PostalAddressForm({
  postal: { address: saved, canEdit },
  fromWebsite,
}: {
  postal: NonNullable<Outputs['sending']['postalAddress']>;
  fromWebsite?: string;
}) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const id = useId();
  // Only offered: nothing is saved until the person presses Save.
  const [address, setAddress] = useState(saved ?? (canEdit ? fromWebsite : undefined) ?? '');
  const save = useMutation(
    trpc.sending.setPostalAddress.mutationOptions({
      onSettled: () =>
        queryClient.invalidateQueries({ queryKey: trpc.sending.postalAddress.queryKey() }),
    }),
  );
  const value = address.trim();
  const notes = [
    !value && m['sending.postalMissing'](),
    !saved && !!value && value === fromWebsite && m['sending.postalFromWebsite'](),
    !canEdit && m['errors.ownersAndAdminsOnly'](),
  ].filter(Boolean);

  return (
    <SettingsGroup>
      <form
        className="px-4 py-3"
        onSubmit={(event) => {
          event.preventDefault();
          act(save.mutateAsync({ address: value }), m['sending.postalSaved']());
        }}
      >
        <label htmlFor={id} className={rowTitle}>
          {m['sending.postalTitle']()}
        </label>
        <p className={rowDescription}>{m['sending.postalDescription']()}</p>
        <div className="mt-3 grid gap-2 sm:grid-cols-[1fr_auto]">
          <Input
            id={id}
            aria-describedby={`${id}-note`}
            autoComplete="street-address"
            maxLength={200}
            readOnly={!canEdit}
            placeholder={m['sending.postalPlaceholder']()}
            className={cn(field, 'h-8', !value && 'border-warning')}
            value={address}
            onChange={(event) => setAddress(event.target.value)}
          />
          <p
            id={`${id}-note`}
            className={cn(rowDescription, 'empty:hidden sm:col-span-2', !value && 'text-warning')}
          >
            {notes.join(' ')}
          </p>
          {canEdit && (
            <Button
              type="submit"
              className={cn(primaryButton, 'justify-self-end sm:col-start-2 sm:row-start-1')}
              disabled={save.isPending || !value || value === saved}
            >
              {m['common.actions.save']()}
            </Button>
          )}
        </div>
      </form>
    </SettingsGroup>
  );
}
