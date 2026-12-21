/** The white full-width button the sign-up page uses. */
export const primaryButton =
  'h-12 w-full rounded-lg bg-white text-base font-medium text-black hover:bg-white/90';

/** The bordered list the settings rows use. */
export const rowList =
  'divide-y divide-[#E7E7E7] overflow-hidden rounded-xl border border-[#E7E7E7] bg-[#FAFAFA] dark:divide-[#252525] dark:border-[#252525] dark:bg-[#141414]';

/** A square icon tile, as on settings rows. */
export const iconTile =
  'text-iconLight dark:text-iconDark flex size-8 shrink-0 items-center justify-center rounded-lg border border-[#E7E7E7] bg-white dark:border-[#252525] dark:bg-[#202020] [&_svg]:size-4';

/** A row of choices in one pill, as Light / Dark / System. */
export const segmentGroup = 'bg-segment flex items-center gap-0.5 rounded-lg p-0.5';

/** One choice in a segmentGroup. */
export const segmentItem = (selected: boolean) =>
  `flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors ${
    selected
      ? 'bg-segment-selected text-foreground shadow-xs'
      : 'text-muted-foreground hover:text-foreground'
  }`;
