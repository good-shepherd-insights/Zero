import { brand } from '../brand';
import * as he from 'he';

/** Longest preview kept for the mail list. */
const PREVIEW_LENGTH = 200;

/** Where the earlier conversation, a signature or our own footer starts in a plain-text body. */
const TAIL = new RegExp(
  [
    String.raw`^On\b[^\n]*(\n[^\n]*)?\bwrote:\s*$`, // "On <date>, <name> wrote:", maybe wrapped
    String.raw`^-- ?$`, // signature delimiter
    String.raw`^-+ ?Original Message ?-+`,
    String.raw`^Sent via\s+${brand.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\b`,
  ].join('|'),
  'im',
);

/** HTML of quoted replies (Gmail, Outlook, Apple Mail) starts here. */
const QUOTED_HTML = /<blockquote|<div[^>]+(gmail_quote|divRplyFwdMsg|moz-cite-prefix)/i;

const squash = (text: string) =>
  he.decode(text).replace(/\s+/g, ' ').trim().slice(0, PREVIEW_LENGTH);

/**
 * The mail list preview: what the person wrote, without quoted replies, signature or our
 * footer. A message that is nothing but those keeps its whole text.
 */
export const previewText = (text: string | undefined, html: string): string => {
  const toText = (markup: string) =>
    markup
      .replace(/<(br|\/p|\/div)\b[^>]*>/gi, '\n')
      .replace(/<[^>]*>/g, ' ')
      .replace(/^[ \t]+/gm, ''); // tags at a line's start leave spaces that would hide the markers
  const body = text ?? toText(html.split(QUOTED_HTML)[0]!);
  const written = body
    .split(TAIL)[0]!
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('>'))
    .join('\n');
  return squash(written) || squash(text ?? toText(html));
};
