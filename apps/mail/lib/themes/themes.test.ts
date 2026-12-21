import { contrast, NEUTRAL, palette, presetName, textOn, themeChoices, themeCss } from '.';
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import config from './themes.json';
import Color from 'color';

describe('themeChoices', () => {
  it('offers the website colours first, then neutral, then every preset', () => {
    const choices = themeChoices({
      colours: ['#13315c', '#e07a1f', '#f6f4ef'],
      domain: 'a.example',
    });
    expect(choices.map((c) => c.id)).toEqual([
      'brand',
      'neutral',
      ...config.presets.map((p) => p.id),
    ]);
    expect(choices[0]!.detail).toContain('a.example');
    expect(choices[1]!.theme).toBeUndefined();
  });

  it('takes website colours in any case', () => {
    const [brand] = themeChoices({
      colours: ['#13315C', '#E07A1F', '#F6F4EF'],
      domain: 'a.example',
    });
    expect(brand!.theme!.colours).toEqual(['#13315c', '#e07a1f', '#f6f4ef']);
  });

  it('leaves the brand out without three website colours', () => {
    expect(themeChoices({ colours: ['#13315c'], domain: 'a.example' })[0]!.id).toBe('neutral');
  });

  it('has a name message for every preset in themes.json', () => {
    for (const { id } of config.presets) expect(presetName(id)).toBeTruthy();
  });
});

describe('themeCss', () => {
  it('writes every token for light and dark', () => {
    const css = themeCss({ id: 'brand', colours: ['#13315c', '#e07a1f', '#f6f4ef'] });
    expect(css).toMatch(/^:root\{--canvas:#[0-9a-f]{6};/);
    expect(css).toContain('.dark{--canvas:');
    for (const token of ['--primary:', '--primary-foreground:', '--selected:', '--ai-subtle:'])
      expect(css.split(token)).toHaveLength(3);
  });

  it('writes Neutral when no theme is saved', () => {
    expect(themeCss()).toBe(
      themeCss({ id: 'neutral', colours: [...NEUTRAL, '#000000', '#000000'] as never }),
    );
  });

  it('writes nothing for colours that are not plain hex', () => {
    expect(
      themeCss({ id: 'x', colours: ['red}body{display:none', '#000000', '#ffffff'] } as never),
    ).toBe('');
  });
});

describe('textOn', () => {
  it('picks whichever of black and white reads better', () => {
    expect(textOn('#ffffff')).toBe('#000000');
    expect(textOn('#13315c')).toBe('#ffffff');
  });
});

// Brands that break naive theming: no hue, neon, pure red, and a two-colour brand.
const STRESS = [
  ['#111111'],
  ['#f7f7f2'],
  ['#e5ff00'],
  ['#ff0000'],
  ['#808080'],
  ['#1b365d', '#f08a3c'],
];
// Every hue at full strength, so no brand colour outside the list above fails either.
const HUES = Array.from({ length: 12 }, (_, i) => [
  `#${Color.hsl(i * 30, 100, 50)
    .hex()
    .slice(1)
    .toLowerCase()}`,
]);
const BRANDS = [NEUTRAL, ...config.presets.map((p) => p.colours), ...STRESS, ...HUES];
const { text, ui } = config.contrast;
const SURFACES = ['surface', 'canvas', 'sidebar-background', 'raised', 'selected'];

describe.each(
  BRANDS.flatMap((b) =>
    (['light', 'dark'] as const).map((mode) => [b.join('+'), mode, b] as const),
  ),
)('WCAG AA for %s in %s', (_, mode, brand) => {
  const p = palette(brand, mode);
  const pass = (fg: string, bg: string, min: number) =>
    expect(contrast(p[fg]!, p[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(min);

  it('text and muted text on every surface', () => {
    for (const bg of [...SURFACES, 'strong']) pass('foreground', bg, text);
    for (const bg of [...SURFACES, 'strong']) pass('muted-foreground', bg, text);
  });

  it('the brand colour as a button, a link and a focus ring', () => {
    pass('primary-foreground', 'primary', text);
    pass('primary', 'surface', text);
    pass('primary', 'canvas', ui);
  });

  it('status colours as text, on their tint, and as fills', () => {
    for (const name of Object.keys(config.status.hues)) {
      pass(name, 'surface', text);
      pass(name, `${name}-subtle`, text);
      pass(`${name}-foreground`, name, text);
    }
  });
});

describe('globals.css', () => {
  const css = readFileSync(new URL('../../app/globals.css', import.meta.url), 'utf8');
  it.each(['light', 'dark'] as const)("first-paint %s tokens are Neutral's palette", (mode) => {
    const block = css.split(`/* tokens:${mode} */`)[1]!.split(`/* /tokens:${mode} */`)[0]!;
    const written = Object.fromEntries(
      [...block.matchAll(/--([\w-]+): (#\w+);/g)].map((m) => [m[1], m[2]]),
    );
    expect(written).toEqual(palette(NEUTRAL, mode));
  });
});
