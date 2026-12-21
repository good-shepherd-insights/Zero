import { described, parseAnswer, proven } from './facts';
import { describe, expect, it } from 'vitest';
import type { Page } from '@zero/reader';

const pages = [
  {
    url: 'https://bayside.example/',
    text: 'Bayside Comfort Heating & Air\nFurnace and AC repair for Anne Arundel County homes since 2009.',
  },
  {
    url: 'https://bayside.example/contact',
    name: 'Contact',
    text: 'Call (410) 555-0147\n212 Ritchie Hwy\nSevera Park, MD 21146\ntel:+14105550147',
  },
];

describe('proven', () => {
  it('keeps a fact only where its quote is on the page it names and holds the value', () => {
    const answer = parseAnswer(
      JSON.stringify({
        facts: [
          {
            field: 'name',
            value: 'Bayside Comfort Heating & Air',
            quote: 'Bayside Comfort Heating & Air',
            page: 0,
          },
          // Invented: the quote is not on that page.
          { field: 'phone', value: '(410) 555-9999', quote: 'Call (410) 555-9999', page: 1 },
          { field: 'phone', value: '410-555-0147', quote: 'tel:+14105550147', page: 1 },
          {
            field: 'address',
            value: '212 Ritchie Hwy, Severa Park, MD 21146',
            quote: '212 Ritchie Hwy Severa Park, MD 21146',
            page: 1,
          },
          { field: 'bogus', value: 'x', quote: 'x', page: 0 },
        ],
      }),
    );
    expect(proven(pages, answer)).toEqual([
      expect.objectContaining({ field: 'name', from: null, url: 'https://bayside.example/' }),
      expect.objectContaining({ field: 'phone', value: '410-555-0147', from: 'Contact' }),
      expect.objectContaining({
        field: 'address',
        value: '212 Ritchie Hwy, Severa Park, MD 21146',
      }),
    ]);
  });

  it('drops an address with no number, and our wording without a real quote', () => {
    const answer = parseAnswer(
      `Here you go: ${JSON.stringify({
        facts: [{ field: 'address', value: 'Severa Park', quote: 'Severa Park', page: 1 }],
        help: {
          text: 'homeowners keep their heating running.',
          quote: 'Furnace and AC repair',
          page: 0,
        },
        topics: { text: 'repair visits', quote: 'Not on the site', page: 0 },
      })}`,
    );
    expect(proven(pages, answer)).toEqual([]);
    expect(described(pages, answer)).toEqual([
      expect.objectContaining({ part: 'help', text: 'homeowners keep their heating running' }),
    ]);
  });

  it('reads phones and addresses written outside the US', () => {
    const uk: Page[] = [
      {
        url: 'https://a.example/',
        text: 'Rose Cottage, Mill Lane, Ambridge AB1 2CD. Ring 020 7946 0000.',
      },
    ];
    const answer = parseAnswer(
      JSON.stringify({
        facts: [
          { field: 'phone', value: '+44 20 7946 0000', quote: 'Ring 020 7946 0000', page: 0 },
          {
            field: 'address',
            value: 'Rose Cottage, Mill Lane, Ambridge AB1 2CD',
            quote: 'Rose Cottage, Mill Lane, Ambridge AB1 2CD',
            page: 0,
          },
        ],
      }),
    );
    expect(proven(uk, answer).map((fact) => fact.field)).toEqual(['phone', 'address']);
  });

  /** Whether `value` is kept as the phone when the page says `quote`. */
  const phoneKept = (value: string, quote: string) =>
    proven(
      [{ url: 'https://a.example/', text: quote }],
      parseAnswer(JSON.stringify({ facts: [{ field: 'phone', value, quote, page: 0 }] })),
    ).length === 1;

  it('matches a phone across national, bare country code, + and 00 forms', () => {
    expect(phoneKept('(800) 555-1234', 'Call 1-800-555-1234')).toBe(true);
    expect(phoneKept('+44 20 7946 0000', 'Ring 020 7946 0000')).toBe(true);
    expect(phoneKept('020 7946 0000', 'Ring 0044 20 7946 0000')).toBe(true);
    expect(phoneKept('+49 30 1234567', 'Tel. 030 1234567')).toBe(true);
  });

  it('does not match a different number that shares its last digits', () => {
    // An area code is not a country code: "020" is national, so "20" is London, not Egypt.
    expect(phoneKept('7946 0000', 'Ring 020 7946 0000')).toBe(false);
    expect(phoneKept('4567890', 'Call +44 1234 567890')).toBe(false);
    expect(phoneKept('555 1234', 'Call 800 555 1234')).toBe(false);
    // 99 is not a code, and neither is any three digits starting with 1.
    expect(phoneKept('20 7946 0000', 'Call +99 20 7946 0000')).toBe(false);
    expect(phoneKept('20 7946 0000', 'Call +123 20 7946 0000')).toBe(false);
  });

  it('drops an address that is only words or only opening hours', () => {
    for (const value of ['Sales, Support, Billing', 'Open 9-5'])
      expect(
        proven(
          [{ url: 'https://a.example/', text: value }],
          parseAnswer(
            JSON.stringify({ facts: [{ field: 'address', value, quote: value, page: 0 }] }),
          ),
        ),
      ).toEqual([]);
  });

  it('drops the sentence start the model repeats', () => {
    const answer = parseAnswer(
      JSON.stringify({
        facts: [],
        topics: {
          text: 'Most mail is about furnace repair.',
          quote: 'Furnace and AC repair',
          page: 0,
        },
      }),
    );
    expect(described(pages, answer)).toEqual([
      expect.objectContaining({ part: 'topics', text: 'furnace repair' }),
    ]);
  });

  it('reads malformed replies as nothing found', () => {
    expect(parseAnswer(null)).toEqual({ facts: [] });
    expect(parseAnswer('{not json')).toEqual({ facts: [] });
  });
});
