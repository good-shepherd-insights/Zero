/**
 * Themes the app can wear, from pluggable sources: the business's own website colours, the
 * neutral default and the presets in themes.json. A new source is one more entry in `sources`.
 */
import { hexColour, type UserSettings } from '@zero/server/schemas';
import Color, { type ColorInstance } from 'color';
import { m } from '@/paraglide/messages';
import config from './themes.json';

/** Main, accent and paper, as "#rrggbb". */
export type Theme = NonNullable<UserSettings['theme']>;

/** One row in the picker; `theme` is none for the neutral default. */
export type ThemeChoice = { id: string; name: string; detail: string; theme?: Theme };

type Source = (from: { colours?: string[]; domain?: string }) => ThemeChoice[];

/** Three colours as a theme; any case of hex is taken, anything else is not a theme. */
const asTheme = (id: string, colours: string[] = []): Theme | undefined => {
  const lower = colours.map((c) => c.toLowerCase());
  return lower.length === 3 && lower.every((c) => hexColour.safeParse(c).success)
    ? { id, colours: lower as Theme['colours'] }
    : undefined;
};

/** A preset's name is the signup.theme.presets.<id> message, so a preset needs one. */
const message = (key: string) =>
  (m as unknown as Record<string, (() => string) | undefined>)[key]?.();
export const presetName = (id: string) => message(`signup.theme.presets.${id}`);

const sources: Source[] = [
  ({ colours, domain }) => {
    const theme = asTheme('brand', colours);
    return theme && domain
      ? [
          {
            id: 'brand',
            name: m['signup.theme.brand'](),
            detail: m['signup.theme.fromDomain']({ domain }),
            theme,
          },
        ]
      : [];
  },
  () => [{ id: 'neutral', name: m['signup.theme.neutral'](), detail: m['signup.theme.default']() }],
  () =>
    config.presets.flatMap(({ id, colours }) => {
      const [theme, name] = [asTheme(id, colours), presetName(id)];
      const detail = message(`signup.theme.tones.${id}`) ?? m['signup.theme.preset']();
      return theme && name ? [{ id, name, detail, theme }] : [];
    }),
];

/** Every theme on offer for this business, its own first. */
export const themeChoices = (from: { colours?: string[]; domain?: string }) =>
  sources.flatMap((source) => source(from));

type Mode = 'light' | 'dark';
type Oklch = [l: number, c: number, h: number];

// color@5 converts OKLCH at runtime but its typings omit the model, hence these two casts.
const toOklch = (hex: string) =>
  (Color(hex) as unknown as { oklch(): ColorInstance }).oklch().array() as Oklch;
const fromOklch = (l: number, c: number, h: number) => Color([l, c, h], 'oklch' as never);

/** The colour at this lightness and hue with the most chroma up to `c` that sRGB can show, so
 * clipping never moves the lightness the contrast depends on. */
const inGamut = (l: number, c: number, h: number) => {
  for (let k = c; k > 0; k -= 0.25)
    if (Math.abs(toOklch(fromOklch(l, k, h).hex())[0] - l) < 0.6)
      return fromOklch(l, k, h).hex().toLowerCase();
  return fromOklch(l, 0, h).hex().toLowerCase();
};

export const contrast = (a: string, b: string) => Color(a).contrast(Color(b));
/** Black or white, whichever has more contrast on `hex`. */
export const textOn = (hex: string) =>
  contrast(hex, '#ffffff') >= contrast(hex, '#000000') ? '#ffffff' : '#000000';

/** Every colour token the app paints in one mode, as CSS variable name -> "#rrggbb". */
export type Palette = Record<string, string>;

/**
 * The one theme algorithm: a brand's main colour (and optional accent) in, every token out.
 * Surfaces sit at fixed OKLCH lightness tinted with the brand's hue; buttons wear the brand at a
 * lightness clamped so their text passes AA; status colours keep their own hue. The tone recipe
 * is config (themes.json), so tuning it re-themes everyone with no data change.
 */
export const palette = ([mainHex, accentHex = mainHex]: readonly string[], mode: Mode): Palette => {
  const [main, accent] = [toOklch(mainHex!), toOklch(accentHex!)];
  const grey = config.greyChroma;
  // The tint's hue comes from whichever brand colour has one; an all-grey brand gets grey surfaces.
  const tint = main[1] >= grey ? main : accent;
  const [, chroma, hue] = tint[1] >= grey ? tint : [0, 0, 0];
  const out: Palette = {};
  for (const [name, [l, share, cap]] of Object.entries(config.ramp[mode]))
    out[name] = inGamut(l, Math.min(chroma * share, cap), hue);
  // Light buttons wear main, dark ones accent, so a two-colour brand shows both.
  const src = mode === 'light' ? main : accent;
  const { min, max } = config.primary[mode];
  // A grey has no hue to show, so its buttons take the strongest tone the mode allows.
  const tone =
    src[1] < grey ? (mode === 'light' ? min : max) : Math.min(max, Math.max(min, src[0]));
  out.primary = inGamut(tone, Math.min(src[1], config.maxChroma), src[1] < grey ? hue : src[2]);
  out['primary-foreground'] = textOn(out.primary);
  out.selected = Color(out.surface!)
    .mix(Color(out.primary), config.selectedShare[mode] / 100)
    .hex()
    .toLowerCase();
  for (const [name, [h, c]] of Object.entries(config.status.hues)) {
    const tones = config.status[mode];
    out[name] = inGamut(tones.solid[0], c * tones.solid[1], h);
    out[`${name}-foreground`] = textOn(out[name]!);
    out[`${name}-subtle`] = inGamut(tones.subtle[0], c * tones.subtle[1], h);
    out[`${name}-border`] = inGamut(tones.border[0], c * tones.border[1], h);
  }
  return out;
};

/** The neutral default's colours, run through the same algorithm as any brand. */
export const NEUTRAL = config.neutral;

/** What a theme paints in each mode, for the picker's thumbnails. */
export const themeColours = (theme: Theme | undefined, dark: boolean) => {
  const p = palette(theme?.colours ?? NEUTRAL, dark ? 'dark' : 'light');
  return {
    button: p.primary!,
    buttonText: p['primary-foreground']!,
    page: p.canvas!,
    side: p['sidebar-background']!,
    pane: p.surface!,
  };
};

const declarations = (p: Palette) =>
  Object.entries(p)
    .map(([name, value]) => `--${name}:${value};`)
    .join('');

/**
 * The CSS that puts a theme (Neutral when none) on every token in both modes. The colours are
 * checked as hex first, since this text goes into a style element.
 */
export const themeCss = (theme?: Theme) => {
  if (theme && !asTheme(theme.id, theme.colours)) return '';
  const colours = theme?.colours ?? NEUTRAL;
  return `:root{${declarations(palette(colours, 'light'))}}.dark{${declarations(palette(colours, 'dark'))}}`;
};
