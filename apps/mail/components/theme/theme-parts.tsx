/** Picker pieces shared by the sign-up theme step and Settings > Appearance. */
import { themeColours, type ThemeChoice } from '@/lib/themes';
import { segmentGroup, segmentItem } from '@/lib/row-styles';
import { Laptop, Moon, Sun } from 'lucide-react';
import { m } from '@/paraglide/messages';
import { cn } from '@/lib/utils';

export type Mode = 'light' | 'dark' | 'system';

const modes = [
  { value: 'light', label: () => m['common.themes.light'](), icon: Sun },
  { value: 'dark', label: () => m['common.themes.dark'](), icon: Moon },
  { value: 'system', label: () => m['common.themes.system'](), icon: Laptop },
] as const;

/** The neutral default's look, from the app's own tokens. */
export const NEUTRAL = {
  button: 'var(--primary)',
  buttonText: 'var(--primary-foreground)',
  page: 'var(--background)',
  side: 'var(--muted)',
};
const NEUTRAL_SWATCHES = ['var(--background)', 'var(--muted)', 'var(--skyBlue)'];
/** A theme's colours in order (schemas.ts theme.colours); also the swatch keys. */
const SWATCH_ROLES = ['main', 'accent', 'paper'] as const;
const THUMB_PANES = [
  { pane: 'list', rows: 4 },
  { pane: 'message', rows: 3 },
];

/** What `choice` paints in this mode. */
export const lookOf = (choice: ThemeChoice, dark: boolean) =>
  choice.theme ? themeColours(choice.theme, dark) : NEUTRAL;

/** Light / Dark / System in one pill. */
export function ModeSwitch({ value, onChange }: { value: Mode; onChange: (mode: Mode) => void }) {
  return (
    <div role="radiogroup" className={segmentGroup}>
      {modes.map(({ value: mode, label, icon: Icon }) => (
        <button
          key={mode}
          type="button"
          role="radio"
          aria-checked={value === mode}
          onClick={() => onChange(mode)}
          className={segmentItem(value === mode)}
        >
          <Icon className="size-3.5" />
          {label()}
        </button>
      ))}
    </div>
  );
}

/** The theme's colours as small chips. */
export function Swatches({ choice, className }: { choice: ThemeChoice; className?: string }) {
  return (
    <span className="flex gap-1">
      {SWATCH_ROLES.map((role, i) => (
        <span
          key={role}
          className={cn('border-border h-5 w-3 rounded-sm border', className)}
          style={{ background: (choice.theme?.colours ?? NEUTRAL_SWATCHES)[i] }}
        />
      ))}
    </span>
  );
}

/** A small sketch of the app in `choice`'s colours: sidebar, list and message panes. */
export function ThemeThumb({ choice, dark }: { choice: ThemeChoice; dark: boolean }) {
  const look = lookOf(choice, dark);
  const bar = 'bg-foreground/15 h-1 rounded-full';
  return (
    <div
      aria-hidden="true"
      className="border-border grid aspect-[16/9] grid-cols-[30%_1fr_0.7fr] gap-1.5 overflow-hidden rounded-lg border p-1.5"
      style={{ background: look.page }}
    >
      <div className="flex flex-col gap-1.5 rounded-md p-1.5" style={{ background: look.side }}>
        <span className="h-2 rounded-sm" style={{ background: look.button }} />
        <span className="bg-foreground/10 h-1.5 rounded-sm" />
        <span className={cn(bar, 'w-2/3')} />
        <span className={cn(bar, 'w-1/2')} />
      </div>
      {THUMB_PANES.map(({ pane, rows }) => (
        <div key={pane} className="bg-foreground/5 flex flex-col gap-2 rounded-md p-1.5">
          {Array.from({ length: rows }, (_, i) => (
            <span key={i} className={cn(bar, i % 2 ? 'w-1/2' : 'w-4/5')} />
          ))}
        </div>
      ))}
    </div>
  );
}
