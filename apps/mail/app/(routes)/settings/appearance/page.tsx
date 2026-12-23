import { SettingsGroup, SettingsRow, primaryButton } from '@/components/settings/settings-ui';
import { ModeSwitch, Swatches, ThemeThumb, type Mode } from '@/components/theme/theme-parts';
import { useSaveSettings, useSettings } from '@/hooks/use-settings';
import { SettingsCard } from '@/components/settings/settings-card';
import { useActiveConnection } from '@/hooks/use-connections';
import { LoadFailed } from '@/components/ui/load-failed';
import type { UserSettings } from '@zero/server/schemas';
import { useTRPC } from '@/providers/query-provider';
import { useMutation } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Check, Loader2 } from 'lucide-react';
import { themeChoices } from '@/lib/themes';
import { m } from '@/paraglide/messages';
import { useTheme } from 'next-themes';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { toast } from 'sonner';

const card = (selected: boolean) =>
  cn(
    'relative rounded-xl border p-3 text-left transition-colors',
    selected ? 'border-foreground ring-foreground ring-1' : 'hover:border-foreground/30',
  );

const Tick = () => (
  <span className="bg-foreground text-background absolute right-3 top-3 flex size-6 items-center justify-center rounded-full">
    <Check className="size-3.5" />
  </span>
);

/**
 * Light, dark or system, and the colours the app wears: the business's own (read from its
 * website, as at sign-up), the neutral default or a preset. Saved to settings; ThemeStyle wears it.
 */
export default function AppearancePage() {
  const { data, isLoadingError, error, refetch } = useSettings();
  if (isLoadingError) return <LoadFailed error={error} onRetry={refetch} />;
  return data?.settings ? <Appearance settings={data.settings} /> : null;
}

function Appearance({ settings }: { settings: UserSettings }) {
  const { data: connection } = useActiveConnection();
  const { theme, systemTheme, resolvedTheme, setTheme } = useTheme();
  const trpc = useTRPC();
  const save = useSaveSettings();
  const look = useMutation(trpc.onboarding.look.mutationOptions());
  const saved = settings.theme;
  const [mode, setMode] = useState<Mode>(settings.colorTheme || (theme as Mode) || 'system');
  const [colours, setColours] = useState<string[] | undefined>(
    saved?.id === 'brand' ? saved.colours : undefined,
  );
  const [pickedId, setPickedId] = useState(saved?.id ?? 'neutral');

  const domain = connection?.email.split('@')[1];
  const choices = themeChoices({ colours, domain });
  const brand = choices.find((c) => c.id === 'brand');
  const presets = choices.filter((c) => c !== brand);
  const picked = choices.find((c) => c.id === pickedId) ?? presets[0]!;
  const dark = resolvedTheme === 'dark';

  async function changeMode(next: Mode) {
    setMode(next);
    const update = () => setTheme(next);
    const resolved = next === 'system' ? systemTheme : next;
    if (!document.startViewTransition || resolved === resolvedTheme) return update();
    document.documentElement.style.viewTransitionName = 'theme-transition';
    await document.startViewTransition(update).finished;
    document.documentElement.style.viewTransitionName = '';
  }

  const readWebsite = (website: string) =>
    look.mutate(
      { website },
      {
        onSuccess: ({ colours: found }) => {
          setColours(found);
          setPickedId('brand');
        },
      },
    );

  return (
    <SettingsCard
      title={m['pages.settings.appearance.title']()}
      description={m['pages.settings.appearance.description']()}
      action={
        <Button
          className={primaryButton}
          disabled={save.isPending}
          onClick={() =>
            toast.promise(save.mutateAsync({ colorTheme: mode, theme: picked.theme ?? null }), {
              success: m['common.settings.saved'](),
              error: m['common.settings.failedToSave'](),
            })
          }
        >
          {save.isPending ? m['common.actions.saving']() : m['common.actions.saveChanges']()}
        </Button>
      }
    >
      <SettingsGroup>
        <SettingsRow title={m['pages.settings.appearance.theme']()}>
          <ModeSwitch value={mode} onChange={(next) => void changeMode(next)} />
        </SettingsRow>
      </SettingsGroup>

      {domain && (
        <section className="space-y-2">
          <h2 className="text-muted-foreground text-[13px]">
            {m['pages.settings.appearance.business']()}
          </h2>
          {brand ? (
            <button
              type="button"
              role="radio"
              aria-checked={picked.id === 'brand'}
              onClick={() => setPickedId('brand')}
              className={cn(
                card(picked.id === 'brand'),
                'grid w-full gap-4 sm:grid-cols-[minmax(0,2fr)_3fr]',
              )}
            >
              <ThemeThumb choice={brand} dark={dark} />
              <span className="flex flex-col gap-2 pr-8 sm:pt-4">
                <span className="flex items-center gap-2 text-sm font-medium">
                  {domain}
                  <span className="bg-foreground/10 text-muted-foreground rounded px-1.5 py-0.5 text-xs font-normal">
                    {m['pages.settings.appearance.brandTag']()}
                  </span>
                </span>
                <span className="text-muted-foreground text-[13px] leading-snug">
                  {m['pages.settings.appearance.brandDetail']({ domain })}
                </span>
                <Swatches choice={brand} className="size-6 rounded-full" />
              </span>
              {picked.id === 'brand' && <Tick />}
            </button>
          ) : (
            <SettingsGroup>
              <SettingsRow
                title={m['pages.settings.appearance.fromWebsite']()}
                description={
                  look.isError
                    ? m['pages.settings.appearance.readFailed']({ domain })
                    : m['pages.settings.appearance.useWebsiteDetail']({ domain })
                }
              >
                <Button
                  variant="outline"
                  className={primaryButton}
                  disabled={look.isPending}
                  onClick={() => readWebsite(domain)}
                >
                  {look.isPending && <Loader2 className="size-3.5 animate-spin" />}
                  {look.isPending
                    ? m['pages.settings.appearance.reading']()
                    : m['pages.settings.appearance.useWebsite']()}
                </Button>
              </SettingsRow>
            </SettingsGroup>
          )}
        </section>
      )}

      <section className="space-y-2">
        <h2 className="text-muted-foreground text-[13px]">
          {m['pages.settings.appearance.presets']()}
        </h2>
        <div role="radiogroup" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {presets.map((choice) => (
            <button
              key={choice.id}
              type="button"
              role="radio"
              aria-checked={picked.id === choice.id}
              onClick={() => setPickedId(choice.id)}
              className={cn(card(picked.id === choice.id), 'flex flex-col gap-2')}
            >
              <ThemeThumb choice={choice} dark={dark} />
              <span className="flex items-baseline justify-between gap-2 px-1">
                <span className="text-sm font-medium">{choice.name}</span>
                <span className="text-muted-foreground text-[13px]">{choice.detail}</span>
              </span>
            </button>
          ))}
        </div>
      </section>

      <p className="text-muted-foreground text-[13px] leading-snug">
        {m['pages.settings.appearance.note']()}
      </p>
    </SettingsCard>
  );
}
