/**
 * Themes the app can wear, from pluggable sources: the business's own website colours, the
 * neutral default and the presets in themes.json. A new source is one more entry in `sources`.
 */
import { hexColour, type UserSettings } from '@zero/server/schemas';
import { m } from '@/paraglide/messages';
import config from './themes.json';
import { z } from 'zod';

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

// WCAG 2 relative luminance, to put black or white text on a colour, whichever reads better.
const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
/** Black or white, whichever has more contrast on `hex`. */
export const textOn = (hex: string) =>
  (luminance(hex) + 0.05) / 0.05 > 1.05 / (luminance(hex) + 0.05) ? '#000000' : '#ffffff';

/** Base and main-colour shares (%) of the dark surfaces; checked, since they go into a style element. */
const darkSurface = z
  .object({ base: hexColour, page: z.number().min(0).max(100), side: z.number().min(0).max(100) })
  .parse(config.dark);

/** What a theme paints in each mode: buttons and highlights, and the backgrounds behind them. */
export const themeColours = ({ colours: [main, accent, paper] }: Theme, dark: boolean) => {
  // Dark surfaces are the main colour mixed into a near-black base, so they stay dark whatever it is.
  const tint = (share: number) => `color-mix(in srgb, ${main} ${share}%, ${darkSurface.base})`;
  const button = dark ? accent : main;
  return {
    button,
    buttonText: textOn(button),
    page: dark ? tint(darkSurface.page) : 'var(--background)',
    side: dark ? tint(darkSurface.side) : paper,
  };
};

/**
 * The CSS that puts a theme on the app's tokens in both modes. The colours are checked as hex
 * here too, since this text goes into a style element.
 */
export const themeCss = (theme: Theme) => {
  if (!asTheme(theme.id, theme.colours)) return '';
  const vars = (dark: boolean) => {
    const { button, buttonText, page, side } = themeColours(theme, dark);
    return [
      ['primary', button],
      ['primary-foreground', buttonText],
      ['highlight', button],
      ['highlight-foreground', buttonText],
      ['sidebar-primary', button],
      ['sidebar-primary-foreground', buttonText],
      ['sidebar-background', side],
      ...(dark ? [['background', page]] : []),
    ]
      .map(([name, value]) => `--${name}:${value};`)
      .join('');
  };
  return `:root{${vars(false)}}.dark{${vars(true)}}`;
};
