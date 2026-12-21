import { presetName, textOn, themeChoices, themeCss } from '.';
import { describe, expect, it } from 'vitest';
import config from './themes.json';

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
  it('puts the theme on the tokens for light and dark', () => {
    const css = themeCss({ id: 'brand', colours: ['#13315c', '#e07a1f', '#f6f4ef'] });
    expect(css).toMatch(/^:root\{--primary:#13315c;--primary-foreground:#ffffff;/);
    expect(css).toContain('.dark{--primary:#e07a1f;--primary-foreground:#000000;');
  });

  it('tints the dark surfaces from the main colour and the config base', () => {
    const css = themeCss({ id: 'brand', colours: ['#13315c', '#e07a1f', '#f6f4ef'] });
    const { base, page, side } = config.dark;
    expect(css).toContain(`--sidebar-background:color-mix(in srgb, #13315c ${side}%, ${base});`);
    expect(css).toContain(`--background:color-mix(in srgb, #13315c ${page}%, ${base});`);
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
