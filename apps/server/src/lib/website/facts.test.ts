import { described, parseAnswer, proven } from './facts';
import { describe, expect, it } from 'vitest';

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
