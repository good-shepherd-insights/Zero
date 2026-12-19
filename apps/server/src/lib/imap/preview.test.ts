import { describe, expect, it } from 'vitest';
import { previewText } from './preview';
import { brand } from '../brand';

describe('previewText', () => {
  it('keeps only what the person wrote', () => {
    const text = [
      'Thanks, Friday works.',
      '',
      'On Mon, Dec 1, 2026 at 9:00 AM Ann <ann@shop.com>',
      'wrote:',
      '> Does Friday work?',
    ].join('\n');
    expect(previewText(text, '')).toBe('Thanks, Friday works.');
  });

  it('drops the signature and our footer', () => {
    expect(previewText('See you then.\n-- \nAnn\nShop Inc', '')).toBe('See you then.');
    expect(previewText(`Booked.\nSent via ${brand.name}`, '')).toBe('Booked.');
    const footer = `<p>Sent via <a href="${brand.url}">${brand.name}</a></p>`;
    expect(previewText(undefined, `<p>Booked.</p>${footer}`)).toBe('Booked.');
  });

  it('cuts quoted HTML and keeps line breaks as spaces', () => {
    const html = '<p>Yes&nbsp;please</p><div>Ann</div><div class="gmail_quote">On … wrote:</div>';
    expect(previewText(undefined, html)).toBe('Yes please Ann');
  });

  it('keeps a message that is only a quote', () => {
    expect(previewText('> forwarded line', '')).toBe('> forwarded line');
  });
});
