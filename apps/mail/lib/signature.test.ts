import { signatureHtml, signatureLines } from './signature';
import { describe, expect, it } from 'vitest';

describe('signature', () => {
  it('drops empty parts and escapes what the user typed', () => {
    const lines = signatureLines({
      name: 'Jordan <Reyes>',
      phone: '(410) 555-0147',
      website: 'bayside.example',
    });
    expect(lines).toEqual(['Jordan <Reyes>', '(410) 555-0147 · bayside.example']);
    expect(signatureHtml({ lines })).toContain('Jordan &#60;Reyes&#62;<br>');
    expect(signatureHtml({ lines: [] })).toBe('');
  });
});
