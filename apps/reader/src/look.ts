/** A website's colours and logo, from what its homepage computed (page-script.js). */

type Rgb = [number, number, number];

/** "rgb(1, 2, 3)" as [1, 2, 3]; nothing when it is see-through. */
const channels = (css: string): Rgb | undefined => {
  const [r = NaN, g = NaN, b = NaN, alpha = 1] = (css.match(/^rgba?\((.*)\)$/)?.[1] ?? '')
    .split(/[,\s/]+/)
    .map(Number);
  return [r, g, b].every(Number.isFinite) && alpha > 0.9 ? [r, g, b] : undefined;
};

const hex = (rgb: number[]) =>
  `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;

/** A browser's own link colours say nothing about the business. */
const UNSTYLED = ['#0000ee', '#551a8b'];
const colourful = (rgb: Rgb) =>
  Math.max(...rgb) - Math.min(...rgb) > 60 && !UNSTYLED.includes(hex(rgb));

/**
 * Main and accent: the first two colourful colours the homepage uses, as it uses them. Making
 * them readable is the app's theme algorithm's job (apps/mail/lib/themes), not the reader's.
 */
export const palette = (css: string[]): string[] =>
  [
    ...new Set(
      css
        .map(channels)
        .filter((rgb): rgb is Rgb => rgb !== undefined)
        .filter(colourful)
        .map(hex),
    ),
  ].slice(0, 2);
