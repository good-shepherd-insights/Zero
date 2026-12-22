import { adapter } from 'parse5-htmlparser2-tree-adapter';
import postcss, { type ChildNode } from 'postcss';
import { logError } from './log-error';
import { load } from 'cheerio';
import * as he from 'he';

/** The class around a quoted email. */
export const QUOTED = 'mail-quoted';

/** On the wrapper, over any style of the email: nothing in it paints outside, and it grows to fit. */
const CONTAINED =
  'display:block!important;overflow:hidden!important;min-width:min-content!important;max-width:none!important';

/** What a mailbox (30 s, 128 MB) can take apart in a second or two; more is quoted as text. */
const MAX_MARKUP = 1_000_000;
const MAX_ELEMENTS = 20_000;
const MAX_DEPTH = 512;
const MAX_ATTRIBUTES = 250;
/** Styles past this, in all style sheets or in one attribute, are left out. */
const MAX_SHEETS = 100_000;
const MAX_STYLE = 10_000;

/** Styles for how an element looks where it is; none that put it over something else. */
const LOCAL_STYLES =
  /^(mso-(?!element)[\w-]+|-webkit-text-size-adjust|color|opacity|visibility|display|float|clear|direction|overflow|word-(break|wrap)|overflow-wrap|white-space|vertical-align|table-layout|box-sizing|letter-spacing|line-height|border(?!-image)(-[\w-]+)?|(background|font|list-style|padding|margin)(-[\w-]+)?|text-(align|decoration|transform)(-[\w-]+)?|(min-|max-)?(width|height))$/i;

/** Text that browsers and postcss end at the same place: whole strings, whole brackets, no escapes. */
const isPlain = (css: string) => {
  const rest = css.replace(
    /url\(\s*(?:"[^"\\{}]*"|'[^'\\{}]*'|[^"'()\\{}\s]*)\s*\)|"[^"\\{}]*"|'[^'\\{}]*'|\\[:/.[\]]/gi,
    ' ',
  );
  if (/["'\\{};]|url\(/i.test(rest)) return false;
  const open: string[] = [];
  for (const [bracket] of rest.matchAll(/[()[\]]/g)) {
    if (bracket === '(') open.push(')');
    else if (bracket === '[') open.push(']');
    else if (open.pop() !== bracket) return false;
  }
  return !open.length;
};

/** The CSS, or none when it can't be read. Without comments, and without the line breaks that end a string in a browser only. */
const parsed = (css: string) => {
  try {
    return postcss.parse(
      css.replace(/\/\*(?:[^]*?\*\/|[^]*$)/g, ' ').replace(/<!--|-->|[<\s]+/g, ' '),
      { map: false },
    ).nodes;
  } catch {
    return [];
  }
};

const localStyles = (nodes: ChildNode[]) =>
  nodes
    .flatMap((node) => {
      if (node.type !== 'decl' || !LOCAL_STYLES.test(node.prop) || !isPlain(node.value)) return [];
      // A negative margin moves the element, and calc() can hide one.
      if (/^margin/i.test(node.prop) && /[-(]/.test(node.value)) return [];
      return `${node.prop}:${node.value}${node.important ? '!important' : ''}`;
    })
    .join(';');

const localStyle = (css: string) => (css.length > MAX_STYLE ? '' : localStyles(parsed(css)));

/** `selector` for elements inside the quote only; null when it reaches past it. */
const within = (selector: string) => {
  const root = /^(html|:root)?[\s>]*(body(?![\w-]))?/i.exec(selector)![0];
  const rest = selector.slice(root.length);
  if (/^\s*[+~|]/.test(rest) || !isPlain(selector)) return null;
  return `.${QUOTED}${root.trim() ? '' : ' '}${rest}`;
};

const localSheet = (nodes: ChildNode[]): string =>
  nodes
    .map((node) => {
      if (node.type === 'rule') {
        const selectors = node.selectors.map(within).filter((s) => s !== null);
        return selectors.length ? `${selectors.join(', ')} {${localStyles(node.nodes)}}` : '';
      }
      const media = node.type === 'atrule' && node.name.toLowerCase() === 'media';
      return media && node.nodes && isPlain(node.params)
        ? `@media ${node.params} {${localSheet(node.nodes)}}`
        : '';
    })
    .join('\n');

/** What is left out: code, what only some readers show, and what can hide markup from this check. */
const LEFT_OUT = new Set(
  'style script noscript link meta base title iframe object embed template noframes noembed xmp plaintext svg math'.split(
    ' ',
  ),
);

/** Reading a tag takes the square of its attributes, so they are counted first. */
const checkAttributes = (html: string) => {
  const attribute = /[\s/]*[^\s/>][^\s/>=]*(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'>][^\s>]*)?)?/y;
  // What looks like a tag inside an attribute is read again, which must not add up either.
  let left = 5 * MAX_MARKUP;
  for (const tag of html.matchAll(/<\/?[a-z][^\s/>]*/gi)) {
    const start = tag.index + tag[0].length;
    attribute.lastIndex = start;
    let end = start;
    for (let count = 0; attribute.test(html); count++) {
      end = attribute.lastIndex;
      if (count === MAX_ATTRIBUTES || end - start > left) throw new Error('Too many attributes');
    }
    left -= end - start;
  }
};

/** Builds the tree, and stops at one that is too big: HTML can ask for far more than it is long. */
const limitedTree = () => {
  let elements = 0;
  let depth = 0;
  return {
    ...adapter,
    createElement: (...element: Parameters<typeof adapter.createElement>) => {
      if (++elements > MAX_ELEMENTS) throw new Error('Too many elements');
      return adapter.createElement(...element);
    },
    onItemPush: () => {
      if (++depth > MAX_DEPTH) throw new Error('Too deep');
    },
    onItemPop: () => void depth--,
  };
};

const cleaned = (html: string) => {
  checkAttributes(html);
  // As a reader without scripts sees it: with them, what is inside <noscript> is not looked at.
  const $ = load(html, { scriptingEnabled: false, treeAdapter: limitedTree() });
  let room = MAX_SHEETS;
  const css = $('style')
    .toArray()
    .map((el) => $(el).text())
    .map((sheet) => ((room -= sheet.length) < 0 ? '' : localSheet(parsed(sheet))))
    .join('\n')
    .trim();

  // The email's own <body> can't sit inside another one, so its colours move to the wrapper.
  const body = $('body');
  const background = body.attr('bgcolor');
  const style = [background && `background-color:${background}`, body.attr('style')];
  const wrapper = $('<div>').attr({
    style: [localStyle(style.filter(Boolean).join(';')), CONTAINED].filter(Boolean).join(';'),
    class: [QUOTED, body.attr('class')].filter(Boolean).join(' '),
  });
  // By hand: Cheerio's own ways to find and remove look through all siblings each time.
  const elements = [body.get(0)!];
  for (const el of elements) {
    if (el.attribs.style) el.attribs.style = localStyle(el.attribs.style);
    el.children = el.children.filter(
      (child) => child.type !== 'comment' && !('name' in child && LEFT_OUT.has(child.name)),
    );
    for (const child of el.children) if ('attribs' in child) elements.push(child);
  }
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
  // Images inside the email are most of a big one, and nothing in them needs a look.
  const images: string[] = [];
  const markup = html.replace(
    /data:image\/[\w.+-]+;base64,[A-Za-z0-9+/=]{100,}/gi,
    (image) => `data:image/x-${images.push(image) - 1}.`,
  );
  try {
    if (markup.length > MAX_MARKUP) throw new Error('Too long');
    // Each goes back once: an email naming one many times would grow without end.
    return cleaned(markup).replace(
      /data:image\/x-(\d+)\./g,
      (name, i) => images.splice(Number(i), 1, '')[0] || name,
    );
  } catch (error) {
    logError('Quoted mail', error, undefined, { level: 'warn' });
    return asText(markup);
  }
};
