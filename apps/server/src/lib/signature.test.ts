import {
  signatureBlocks,
  signatureFor,
  signatureHtml,
  signatureLines,
  signaturesOf,
} from './signature';
import { describe, expect, it } from 'vitest';

const full = { id: 'full', name: 'Full', html: '<p>Full</p>' };
const short = { id: 'short', name: 'Short', html: '<p>Short</p>' };

describe('signature', () => {
  it('drops empty parts and escapes what the user typed', () => {
    const lines = signatureLines({
      name: 'Jordan <Reyes>',
      phone: '(410) 555-0147',
      website: 'bayside.example',
    });
    expect(lines).toEqual(['Jordan <Reyes>', '(410) 555-0147 · bayside.example']);
    expect(signatureHtml({ lines })).toContain('<strong>Jordan &#60;Reyes&#62;</strong>');
  });

  it('keeps the sign-up signature until the person saves a list, even an empty one', () => {
    const signature = { lines: ['Jordan'], logo: 'https://bayside.example/logo.png' };
    expect(signaturesOf({ signature })[0]?.html).toContain(
      'src="https://bayside.example/logo.png"',
    );
    expect(signaturesOf({ signature, signatures: [] })).toEqual([]);
    expect(signaturesOf({})).toEqual([]);
    expect(signaturesOf({ signature }, 'Mine')[0]?.name).toBe('Mine');
  });

  it('takes the choice for the email, then the pick of its mailbox, then the first', () => {
    const saved = {
      signatures: [full, short],
      signaturePicks: { box: { reply: 'short', new: null }, stale: { new: 'deleted' } },
    };
    const pick = (connectionId: string, reply: boolean, signatureId?: string | null) =>
      signatureFor(saved, { connectionId, reply, signatureId })?.id;
    expect(pick('box', true)).toBe('short');
    expect(pick('box', false)).toBeUndefined();
    expect(pick('box', false, 'full')).toBe('full');
    expect(pick('box', true, null)).toBeUndefined();
    expect(pick('other', true)).toBe('full');
    expect(pick('stale', false)).toBe('full');
    // Deleted while the email was being written.
    expect(pick('box', true, 'deleted')).toBe('short');
    expect(pick('box', false, 'deleted')).toBeUndefined();
  });

  it('puts one block per signature and keeps blank lines', () => {
    expect(signatureBlocks(undefined, null)).toBe('');
    expect(signatureBlocks('<p style="margin:0"></p>', '<p>Org</p>')).toBe(
      '<div style="margin-top:16px"><p style="margin:0"><br></p></div><div style="margin-top:16px"><p>Org</p></div>',
    );
  });
});
