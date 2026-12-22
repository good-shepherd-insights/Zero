import { describe, expect, it } from 'vitest';
import * as cheerio from 'cheerio';

import { processEmailHtml } from './email-processor';

describe('processEmailHtml', () => {
  it('does not reintroduce executable markup when replacing blocked images', () => {
    const payload =
      '<p>blocked-image breakout test</p><img src="https://example.com/--><img src=x onerror=alert(1)" width="2">';

    const result = processEmailHtml({
      html: payload,
      shouldLoadImages: false,
      theme: 'light',
    });

    const $ = cheerio.load(result.processedHtml);

    expect(result.hasBlockedImages).toBe(true);
    expect($('img').length).toBe(0);
    expect($('[onerror]').length).toBe(0);
    expect($('[data-blocked-image="true"]').length).toBe(1);
    expect(result.processedHtml).not.toContain('<!-- blocked image:');
    expect(result.processedHtml).not.toContain('alert(1)');
  });

  it('keeps inline CID images while external images are blocked', () => {
    const result = processEmailHtml({
      html: '<p>inline image</p><img src="cid:inline-attachment" onerror="alert(1)">',
      shouldLoadImages: false,
      theme: 'light',
    });

    const $ = cheerio.load(result.processedHtml);

    expect(result.hasBlockedImages).toBe(false);
    expect($('img').length).toBe(1);
    expect($('img').attr('src')).toBe('cid:inline-attachment');
    expect($('[onerror]').length).toBe(0);
  });

  describe('inline CSS while pictures are blocked', () => {
    const styleOf = (html: string, shouldLoadImages = false) => {
      const result = processEmailHtml({ html, shouldLoadImages, theme: 'light' });
      return {
        style: cheerio.load(result.processedHtml)('div').attr('style'),
        blocked: result.hasBlockedImages,
      };
    };

    it.each([
      ['url', 'background-image:url(https://x.test/a.png)'],
      ['escaped url', 'background:u\\72 l(https://x.test/a.png)'],
      ['image-set', "background-image:image-set('https://x.test/a.png' 1x)"],
      ['custom property', '--x:u\\72l(https://x.test/a.png);background-image:var(--x)'],
      ['background shorthand', 'background:#fff url(https://x.test/a.png) no-repeat'],
      ['upper case', 'BACKGROUND:URL(https://x.test/a.png)'],
    ])('drops %s and shows the bar, keeping the rest', (_, css) => {
      const { style, blocked } = styleOf(`<div style="color:red;${css};padding:4px">x</div>`);
      expect(blocked).toBe(true);
      expect(style).toBe('color:red;padding:4px');
    });

    it('keeps ordinary styling unchanged and shows no bar', () => {
      const css =
        'color:rgb(1, 2, 3);background-color:#fde;font:14px/1.4 "Segoe UI", Arial;border:1px solid hsla(0, 0%, 0%, 0.2);width:calc(100% - 8px);margin:0 auto';
      const html = `<div style="${css.replaceAll('"', '&quot;')}">x</div>`;
      expect(styleOf(html)).toEqual({ style: css, blocked: false });
    });

    it('leaves inline CSS alone when pictures load', () => {
      const css = 'background-image:url(https://x.test/a.png)';
      expect(styleOf(`<div style="${css}">x</div>`, true)).toEqual({ style: css, blocked: false });
    });
  });

  describe('style blocks while pictures are blocked', () => {
    const emailCss = (html: string, shouldLoadImages = false) => {
      const result = processEmailHtml({ html, shouldLoadImages, theme: 'light' });
      const $ = cheerio.load(result.processedHtml);
      const css = $('style')
        .toArray()
        .map((el) => $(el).text())
        .filter((t) => !t.includes(':host'))
        .join('\n');
      return { css, blocked: result.hasBlockedImages };
    };

    it.each([
      ['url inside @media', '@media all{div{background:url(https://x.test/a.png)}}'],
      ['list-style inside @media', '@media all{li{list-style:url(https://x.test/a.png)}}'],
      ['image-set', "div{background:image-set('https://x.test/a.png' 1x)}"],
      ['escaped url', 'div{background:u\\72l(https://x.test/a.png)}'],
      ['@import before a rule', "@import 'https://x.test/a.css'; div{color:red}"],
      ['escaped @import', "@\\69mport 'https://x.test/a.css'; div{color:red}"],
      ['@font-face', '@font-face{font-family:x;src:url(https://x.test/a.woff)} div{color:red}'],
      [
        'a rule hidden in a selector string',
        'a"\n{} div{background:image-set(\'https://x.test/a.png\' 1x);width:50px;height:50px} y"{color:red}',
      ],
      [
        'a rule hidden in a selector string inside @media',
        '@media all{a"\n{} div{background:url(https://x.test/a.png)} y"{color:red}}',
      ],
      ['@import after an HTML comment', "<!-- --> @import 'https://x.test/a.css'; div{color:red}"],
      [
        'a newline string in @media params',
        "@media 'a\n{}' {div{background:url(https://x.test/a.png)}}",
      ],
    ])('drops %s and shows the bar', (_, css) => {
      const result = emailCss(`<style>${css}</style><div>x</div>`);
      expect(result.blocked).toBe(true);
      expect(result.css).not.toContain('x.test');
    });

    it('keeps an ordinary responsive block exactly as with pictures allowed', () => {
      const html =
        '<style>.col{width:50%;padding:8px} td > a{color:#333} @media (max-width:600px){.col{width:100% !important;display:block}}</style><div class="col">x</div>';
      const blocked = emailCss(html);
      expect(blocked.blocked).toBe(false);
      expect(blocked.css).toBe(emailCss(html, true).css);
      expect(blocked.css).toContain('@media (max-width:600px)');
      expect(blocked.css).toContain('td > a');
    });
  });

  describe('style blocks with pictures allowed or blocked', () => {
    const scripts = [
      '<style></sty/**/le><details open ontoggle=window.PWN=1>x</details>{}</style><div>x</div>',
      '<style></sty/**/le><iframe srcdoc="<script>parent.PWN=1</script>"></iframe>{}</style><div>x</div>',
      '<style></sty/**/le><input autofocus onfocus=window.PWN=1>{}</style><div>x</div>',
    ];

    it.each(scripts.flatMap((html) => [true, false].map((load) => [html, load] as const)))(
      'a style block cannot end early and add markup: %s (pictures %s)',
      (html, shouldLoadImages) => {
        const result = processEmailHtml({ html, shouldLoadImages, theme: 'light' });
        const $ = cheerio.load(result.processedHtml);
        expect($('details[open], iframe, input').length).toBe(0);
        expect(result.processedHtml).not.toContain('PWN');
        $('style').each((_, el) => expect($(el).text()).not.toContain('</'));
      },
    );

    it.each([
      ["@import 'https://x.test/a.css'; div{color:red}"],
      ["@\\69mport 'https://x.test/a.css'; div{color:red}"],
    ])('drops @import even with pictures allowed: %s', (css) => {
      const result = processEmailHtml({
        html: `<style>${css}</style><div>x</div>`,
        shouldLoadImages: true,
        theme: 'light',
      });
      expect(result.processedHtml).not.toContain('x.test');
    });

    it.each([
      ['nested & rules', '.a{color:red; & .b{color:blue}}'],
      ['a newline inside a value', 'div{font-family:Arial,\n  sans-serif;color:#333}'],
    ])('keeps %s as with pictures allowed', (_, css) => {
      const run = (shouldLoadImages: boolean) =>
        processEmailHtml({
          html: `<style>${css}</style><div>x</div>`,
          shouldLoadImages,
          theme: 'light',
        });
      const blocked = run(false);
      expect(blocked.hasBlockedImages).toBe(false);
      expect(blocked.processedHtml).toBe(run(true).processedHtml);
    });
  });
});
