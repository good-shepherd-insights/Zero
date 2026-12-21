import { cn } from '@/lib/utils';

/** The white full-width button the settings pages use. */
export const primaryButton =
  'h-12 w-full rounded-lg bg-surface text-base font-medium text-foreground hover:bg-surface/90';

/** The sign-up flow's full-width button, from the theme: white on dark, dark on light. */
export const signupButton =
  'bg-primary text-primary-foreground hover:bg-primary/90 h-12 w-full rounded-lg text-base font-medium';

/** The bordered list the settings rows use. */
export const rowList =
  'divide-panel-row-border border-panel-row-border bg-panel-row divide-y overflow-hidden rounded-xl border';

/** A square icon tile, as on settings rows. */
export const iconTile =
  'text-iconLight dark:text-iconDark flex size-8 shrink-0 items-center justify-center rounded-lg border-panel-row-border bg-tile border [&_svg]:size-4';

/** A row of choices in one pill, as Light / Dark / System. */
export const segmentGroup = 'bg-segment flex items-center gap-0.5 rounded-lg p-0.5';

/** One choice in a segmentGroup. */
export const segmentItem = (selected: boolean) =>
  cn(
    'flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors',
    selected
      ? 'bg-segment-selected text-foreground shadow-xs'
      : 'text-muted-foreground hover:text-foreground',
  );
