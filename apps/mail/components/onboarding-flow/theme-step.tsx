import { themeChoices, themeColours, type ThemeChoice } from '@/lib/themes';
import { signupButton, segmentGroup, segmentItem } from '@/lib/row-styles';
import { Check, Laptop, Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { useTheme } from 'next-themes';
import { cn } from '@/lib/utils';
import { useState } from 'react';
import { Shell } from './shell';

const modes = [
  { value: 'light', label: () => m['common.themes.light'](), icon: Sun },
  { value: 'dark', label: () => m['common.themes.dark'](), icon: Moon },
  { value: 'system', label: () => m['common.themes.system'](), icon: Laptop },
] as const;

/** The neutral default's look, from the app's own tokens. */
const NEUTRAL = {
  button: 'var(--primary)',
  buttonText: 'var(--primary-foreground)',
  page: 'var(--background)',
  side: 'var(--muted)',
};
const NEUTRAL_SWATCHES = ['var(--background)', 'var(--muted)', 'var(--skyBlue)'];

/** The inbox as `choice` paints it, so the owner sees it before picking. */
function Preview({
  choice,
  dark,
  business,
}: {
  choice: ThemeChoice;
  dark: boolean;
  business: string;
}) {
  const look = choice.theme ? themeColours(choice.theme, dark) : NEUTRAL;
  const initials = (business.match(/\p{L}+/gu) ?? [])
    .map((word) => word[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  const rows = [
    [m['signup.theme.preview.visit'](), m['signup.theme.preview.visitSubject'](), true],
    [m['signup.theme.preview.quote'](), m['signup.theme.preview.quoteSubject'](), true],
    [m['signup.theme.preview.invoice'](), m['signup.theme.preview.invoiceSubject'](), false],
  ] as const;
  return (
    <div
      aria-hidden="true"
      className="border-border grid min-h-[300px] grid-cols-[120px_minmax(0,1fr)] sm:grid-cols-[minmax(120px,200px)_minmax(0,1fr)] overflow-hidden rounded-xl border text-[13px]"
      style={{ background: look.page }}
    >
      <div className="flex flex-col gap-2 p-3" style={{ background: look.side }}>
        <div className="flex items-center gap-2 font-medium">
          <span
            className="flex size-6 items-center justify-center rounded-md text-[10px]"
            style={{ background: look.button, color: look.buttonText }}
          >
            {initials}
          </span>
          <span className="truncate">{business}</span>
        </div>
        <span
          className="rounded-md py-2 text-center font-medium"
          style={{ background: look.button, color: look.buttonText }}
        >
          {m['mailHome.newEmail']()}
        </span>
        {(['inbox', 'drafts', 'sent', 'archive'] as const).map((folder, i) => (
          <span
            key={folder}
            className={cn('rounded-md px-2.5 py-1.5', i === 0 && 'bg-foreground/10')}
          >
            {m[`navigation.sidebar.${folder}`]()}
          </span>
        ))}
      </div>
      <div className="flex flex-col">
        {rows.map(([from, subject, unread]) => (
          <div key={subject} className="flex items-center gap-3 px-4 py-3">
            <span className="bg-foreground/10 flex size-8 shrink-0 items-center justify-center rounded-full">
              {from[0]}
            </span>
            <span className="min-w-0">
              <span className={cn('flex items-center gap-1.5', unread && 'font-semibold')}>
                {from}
                {unread && (
                  <span className="size-1.5 rounded-full" style={{ background: look.button }} />
                )}
              </span>
              <span className="text-muted-foreground block truncate">{subject}</span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * Light, dark or system, and the colours: the business's own (from its website), the neutral
 * default or a preset. The choice is saved to settings and worn app-wide (ThemeStyle).
 */
export function ThemeStep({ state, settings, nav, next }: StepProps) {
  const { setTheme, resolvedTheme } = useTheme();
  const [mode, setMode] = useState(settings.colorTheme);
  const choices = themeChoices({ colours: state.found?.colours, domain: state.domain });
  const [picked, setPicked] = useState(
    () => choices.find((c) => c.id === settings.theme?.id) ?? choices[0]!,
  );
  const business = state.business?.name || state.domain || m['signup.theme.brand']();
  return (
    <Shell
      {...nav}
      width={960}
      title={m['signup.theme.title']()}
      description={
        choices[0]?.id === 'brand'
          ? m['signup.theme.brandDescription']()
          : m['signup.theme.description']()
      }
    >
      <div className="grid grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_320px]">
        <div className="flex flex-col gap-2">
          <Preview choice={picked} dark={resolvedTheme === 'dark'} business={business} />
          <p className="text-muted-foreground m-0 text-[13px]">
            {m['signup.theme.caption']({ name: picked.name })}
          </p>
        </div>
        <div className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-4">
            <span className="text-sm font-medium">{m['signup.theme.mode']()}</span>
            <div className={segmentGroup}>
              {modes.map(({ value, label, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => {
                    setMode(value);
                    setTheme(value);
                  }}
                  className={segmentItem(mode === value)}
                >
                  <Icon className="size-3.5" />
                  {label()}
                </button>
              ))}
            </div>
          </div>
          <div
            role="radiogroup"
            className="border-panel-row-border divide-panel-row-border divide-y overflow-hidden rounded-xl border"
          >
            {choices.map((choice) => {
              const selected = choice.id === picked.id;
              return (
                <button
                  key={choice.id}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() => setPicked(choice)}
                  className={cn(
                    'flex w-full items-center gap-3 px-4 py-3 text-left',
                    selected && 'bg-foreground/5',
                  )}
                >
                  <span className="flex gap-1">
                    {(choice.theme?.colours ?? NEUTRAL_SWATCHES).map((colour, i) => (
                      <span
                        key={i}
                        className="border-border h-5 w-3 rounded-sm border"
                        style={{ background: colour }}
                      />
                    ))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-medium">{choice.name}</span>
                    <span className="text-muted-foreground block truncate text-[13px]">
                      {choice.detail}
                    </span>
                  </span>
                  <span
                    className={cn(
                      'flex size-5 items-center justify-center rounded-full border',
                      selected
                        ? 'bg-highlight text-highlight-foreground border-transparent'
                        : 'border-border',
                    )}
                  >
                    {selected && <Check className="size-3" />}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
      <Button
        type="button"
        className={signupButton}
        onClick={() => void next({}, { colorTheme: mode, theme: picked.theme })}
      >
        {m['signup.theme.use']()}
      </Button>
    </Shell>
  );
}
