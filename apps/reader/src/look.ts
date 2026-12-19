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

// WCAG 2 relative luminance and contrast ratio.
const linear = (c: number) =>
  c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4;
const luminance = ([r, g, b]: Rgb) => 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
const contrast = (a: Rgb, b: Rgb) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const WHITE: Rgb = [255, 255, 255];
const PALE: Rgb = [247, 247, 247];
/** A browser's own link colours say nothing about the business. */
const UNSTYLED = ['#0000ee', '#551a8b'];
const colourful = (rgb: Rgb) =>
  Math.max(...rgb) - Math.min(...rgb) > 60 && !UNSTYLED.includes(hex(rgb));

/** Main, highlight and background: white reads on the main, and the main reads on the other two. */
export const palette = (css: string[]): string[] => {
  const found = css.map(channels).filter((rgb) => rgb !== undefined);
  let main = found.find(colourful);
  if (!main) return [];
  while (contrast(main, WHITE) < 4.5) main = [main[0] * 0.85, main[1] * 0.85, main[2] * 0.85];
  const chosen = main;
  const readable = found.filter((c) => contrast(c, chosen) >= 4.5);
  const highlight = readable.find(colourful) ?? WHITE;
  const background = readable.find((c) => luminance(c) > 0.85 && hex(c) !== '#ffffff') ?? PALE;
  return [chosen, highlight, background].map(hex);
};
