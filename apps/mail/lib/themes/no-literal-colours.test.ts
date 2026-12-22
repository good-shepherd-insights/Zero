/**
 * Every colour the app paints comes from a theme token (globals.css, written by lib/themes), so a
 * theme reaches the whole app. This fails on a literal colour anywhere else: a hex, an rgb()/hsl()
 * or oklch() call, or a Tailwind palette class such as bg-blue-500 or text-white.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { join, relative } from 'node:path';

const ROOT = new URL('../..', import.meta.url).pathname;
const DIRS = ['app', 'components', 'hooks', 'lib', 'providers', 'config', 'store'];

/** Files that may hold literal colours, and why. Everything else uses tokens. */
const ALLOWED: Record<string, string> = {
  'app/globals.css': 'the token file: Neutral first-paint values and the sign-in palette',
  'app/ai-chat.css': 'token file for the chat kit (shadows only)',
  'lib/themes/': 'the theme algorithm and its config',
  'components/home/': 'signed-out landing page; it has no user theme',
  'components/icons/brands/': "other companies' logos keep their own colours",
  'lib/email-colours.ts': 'colours written into the HTML of mail we send',
  'lib/print-css.ts': 'a printed page is black ink on white paper',
  'lib/mailbox-photo.ts': 'the white behind a see-through photo, saved into its file',
  'lib/label-colours.json': 'label colours are saved with each label and sent to the mail provider',
};

const LITERAL = new RegExp(
  [
    // #rgb, #rgba, #rrggbb, #rrggbbaa; not part of a word, an HTML entity (&#123;) or a CSS
    // attribute selector matching a library's own markup ([stroke='#ccc'])
    String.raw`(?<![\w&/]|=')#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b`,
    // colour functions, not methods of the same name (Color(x).rgb())
    String.raw`(?<!\.)\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(`,
    // Tailwind's own palette; the app's tokens (bg-surface, text-muted-foreground…) are not in it
    String.raw`\b(?:bg|text|border(?:-[trblxy])?|ring|ring-offset|fill|stroke|from|to|via|outline|divide|shadow|decoration|accent|caret|placeholder)-(?:(?:slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d{2,3}|white|black)(?![\w-])`,
    // named CSS colours in style objects and attributes
    String.raw`(?:color|background|fill|stroke|stopColor|stop-color)\s*[:=]\s*['"](?:white|black|red|blue|green|gray|grey)['"]`,
  ].join('|'),
  'g',
);

const files = (dir: string): string[] =>
  readdirSync(join(ROOT, dir), { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? files(join(dir, e.name))
      : /\.(tsx?|css|json)$/.test(e.name) && !/\.test\.tsx?$/.test(e.name)
        ? [join(dir, e.name)]
        : [],
  );

export const literalColours = () =>
  DIRS.flatMap((d) => {
    try {
      return files(d);
    } catch {
      return [];
    }
  })
    .filter((f) => !Object.keys(ALLOWED).some((a) => f.startsWith(a)))
    .flatMap((f) =>
      readFileSync(join(ROOT, f), 'utf8')
        .split('\n')
        .flatMap((line, i) =>
          // comments may name a colour (an issue number such as #1686 reads as one)
          /^\s*(\*|\/\/|\/\*)/.test(line)
            ? []
            : [...line.matchAll(LITERAL)].map((m) => `${relative('.', f)}:${i + 1} ${m[0]}`),
        ),
    );

describe('colours', () => {
  it('come only from theme tokens', () => {
    expect(literalColours()).toEqual([]);
  });

  it('the check catches each kind of literal', () => {
    for (const bad of [
      'bg-[#006FFE]',
      'text-white',
      'dark:bg-neutral-800',
      'fill="#fff"',
      'rgba(0,0,0,.5)',
    ])
      expect(bad.match(LITERAL), bad).not.toBeNull();
    for (const ok of [
      'bg-surface',
      'text-neutral-subtle',
      'border-hairline',
      'href="#top"',
      '&#8203;',
      "[stroke='#ccc']",
      'Color(x).rgb()',
    ])
      expect(ok.match(LITERAL), ok).toBeNull();
  });
});
