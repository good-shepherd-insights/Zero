import { primaryButton, segmentGroup, segmentItem } from '@/lib/row-styles';
import { Laptop, Moon, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { m } from '@/paraglide/messages';
import type { StepProps } from './flow';
import { useTheme } from 'next-themes';
import { useState } from 'react';
import { Shell } from './shell';

const modes = [
  { value: 'light', label: () => m['common.themes.light'](), icon: Sun },
  { value: 'dark', label: () => m['common.themes.dark'](), icon: Moon },
  { value: 'system', label: () => m['common.themes.system'](), icon: Laptop },
] as const;

/**
 * Light, dark or system, as in Settings › Appearance.
 * shortcut: mode only; the brand theme and presets join when the theme registry and website reader land.
 */
export function ThemeStep({ settings, nav, next }: StepProps) {
  const { setTheme } = useTheme();
  const [mode, setMode] = useState(settings.colorTheme);
  return (
    <Shell
      {...nav}
      width={560}
      title={m['signup.theme.title']()}
      description={m['signup.theme.description']()}
    >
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
      <Button
        type="button"
        className={primaryButton}
        onClick={() => void next({}, { colorTheme: mode })}
      >
        {m['signup.continue']()}
      </Button>
    </Shell>
  );
}
