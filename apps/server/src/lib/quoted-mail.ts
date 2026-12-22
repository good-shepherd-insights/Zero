import postcss, { type Root } from 'postcss';
import { logError } from './log-error';
import { load } from 'cheerio';
import * as he from 'he';

/** The class around a quoted email. */
export const QUOTED = 'mail-quoted';

/** Styles for how an element looks where it is; none that put it over something else. */
const LOCAL_STYLES =
  /^(mso-(?!element).+|-webkit-text-size-adjust|color|opacity|visibility|display|float|clear|direction|overflow|word-(break|wrap)|overflow-wrap|white-space|vertical-align|table-layout|box-sizing|letter-spacing|line-height|(background|font|list-style|border|padding|margin)(-.+)?|text-(align|decoration|transform)(-.+)?|(min-|max-)?(width|height))$/i;

const keepLocal = (css: Root) => {
  css.walkDecls((style) => {
    // A negative margin moves the element, and calc() can hide one.
    const moves = /^margin/i.test(style.prop) && /[-(]/.test(style.value);
    if (moves || !LOCAL_STYLES.test(style.prop)) style.remove();
  });
  return css.toString();
};

/** The CSS, or none when it can't be read. */
const parsed = (css: string) => {
  try {
    return postcss.parse(css, { map: false });
  } catch {
    return postcss.root();
  }
};

/** `selector` for elements inside the quote only; null when it reaches past it. */
const within = (selector: string) => {
  const root = /^(html|:root)?[\s>]*(body(?![\w-]))?/i.exec(selector)![0];
  const rest = selector.slice(root.length);
  if (/^\s*[+~|]/.test(rest)) return null;
  return `.${QUOTED}${root.trim() ? '' : ' '}${rest}`;
};

/** What is left out: code, what only some readers show, and what can hide markup from this check. */
const LEFT_OUT = new Set(
  'style script noscript link meta base title iframe object embed template noframes noembed xmp plaintext svg math'.split(
    ' ',
  ),
);

/** What a mailbox can take apart in seconds, with room for images inside it; more is quoted as text. */
const MAX_LENGTH = 5_000_000;
const MAX_TAGS = 60_000;

const cleaned = (html: string) => {
  // As a reader without scripts sees it: with them, what is inside <noscript> is not looked at.
  const $ = load(html, { scriptingEnabled: false });
  const sheets = $('style')
    .toArray()
    .map((el) => {
      // Word wraps its sheets in an HTML comment.
      const css = parsed(
        $(el)
          .text()
          .replace(/<!--|-->|</g, ''),
      );
      css.walkComments((comment) => void comment.remove());
      css.walkAtRules((rule) => void (rule.name.toLowerCase() === 'media' || rule.remove()));
      css.walkRules((rule) => {
        const selectors = rule.selectors.map(within).filter((s) => s !== null);
        if (rule.parent?.type === 'rule' || !selectors.length) rule.remove();
        else rule.selectors = selectors;
      });
      return keepLocal(css);
    });

  // The email's own <body> can't sit inside another one, so its colours move to the wrapper.
  const body = $('body');
  const background = body.attr('bgcolor');
  const style = [background && `background-color:${background}`, body.attr('style')];
  const wrapper = $('<div>').attr({
    style: keepLocal(parsed(style.filter(Boolean).join(';'))),
    class: [QUOTED, body.attr('class')].filter(Boolean).join(' '),
  });
  // By hand: Cheerio's own ways to find and remove look through all siblings each time.
  const elements = [body.get(0)!];
  for (const el of elements) {
    if (el.attribs.style) el.attribs.style = keepLocal(parsed(el.attribs.style));
    el.children = el.children.filter(
      (child) => child.type !== 'comment' && !('name' in child && LEFT_OUT.has(child.name)),
    );
    for (const child of el.children) if ('attribs' in child) elements.push(child);
  }
  const css = sheets.join('\n').trim();
  const [open, close] = $.html(wrapper).split(/(?=<\/div>$)/);
  return `${css && `<style>${css}</style>`}${open}${body.html()}${close}`;
};

/** The words of an email that can't be read as HTML. */
const asText = (html: string) => {
  const words = html
    .split(/<(?=(?:style|script)\b)/i)
    .map((part, i) => (i ? part.replace(/^[^]*?<\/(?:style|script)\s*>/i, '') : part))
    .join('')
    .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h\d)\b[^<>]*>/gi, '\n')
    .replace(/<[^<>]*>/g, '');
  const lines = he
    .decode(words)
    .split('\n')
    .map((line) => line.trim());
  const text = he.escape(lines.filter(Boolean).join('\n'));
  return `<div class="${QUOTED}" style="white-space:pre-wrap">${text}</div>`;
};

/**
 * A quoted email that keeps its looks and changes nothing outside itself: a style sheet in it could
 * hide the message above it, the organization's signature included. Someone else wrote it, so one
 * that can't be cleaned is quoted as text, and never stops the reply.
 */
export const cleanQuotedMail = (html: string) => {
  if (html.length > MAX_LENGTH || html.split('<').length > MAX_TAGS) return asText(html);
  try {
    return cleaned(html);
  } catch (error) {
    logError('Quoted mail', error, undefined, { level: 'warn' });
    return asText(html);
  }
};
