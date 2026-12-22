import { createHash } from 'node:crypto';
import { load } from 'cheerio';

/** Class of the part of an email that holds the signatures the server added; ends in their print. */
export const SIGNED = 'mail-signed-';

/** The same for the same words and number of images, however a provider rewrites the tags. */
const printOf = (html: string) => {
  const $ = load(html);
  const words = $('body').text().replace(/\s+/g, '');
  return createHash('sha256')
    .update(`${$('img').length} ${words}`)
    .digest('hex')
    .slice(0, 16);
};

export const signedPart = (signatures: string) =>
  signatures && `<div class="${SIGNED}${printOf(signatures)}">${signatures}</div>`;

/**
 * An Outlook draft's own text. Exchange sends its stored draft, so one whose sending was cut short
 * is left signed. Taken off only where `signedPart` puts it, and only unchanged: signing twice is
 * better than losing something the person wrote.
 */
export const withoutSignatures = (html: string) => {
  if (!html.includes(SIGNED)) return html;
  const $ = load(html);
  const part = $(`body > div:first-child > div[class^="${SIGNED}"]:last-child`);
  const after = part.get(0)?.next;
  if (after && $(after).text().trim()) return html;
  if (part.attr('class') !== SIGNED + printOf(part.html() ?? '')) return html;
  part.remove();
  return $.html();
};
