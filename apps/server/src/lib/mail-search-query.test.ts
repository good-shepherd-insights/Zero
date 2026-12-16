import {
  evaluateSearchQuery,
  matchSearchTerm,
  parseSearchQuery,
  parseSearchQueryLenient,
  splitSearchTerm,
  type SearchableMessage,
} from './mail-search-query';
import { describe, expect, it } from 'vitest';

const message: SearchableMessage = {
  date: Date.UTC(2026, 5, 15),
  subject: 'Quarterly report',
  from: 'Ann Lee <ann@canva.com>',
  to: 'me@biz.test',
  cc: 'Bob <bob@else.test>',
  bcc: '',
  hasAttachment: false,
};
const now = Date.UTC(2026, 5, 20);
const matches = (query: string, fields: SearchableMessage = message) =>
  evaluateSearchQuery(parseSearchQuery(query), (term) => matchSearchTerm(term, fields, now));

describe('parseSearchQuery', () => {
  it('parses fields, quoted values, NOT, OR and groups', () => {
    expect(parseSearchQuery('from:"Ann Lee" -is:read a OR b')).toEqual({
      kind: 'and',
      nodes: [
        { kind: 'term', value: 'from:"Ann Lee"' },
        { kind: 'not', node: { kind: 'term', value: 'is:read' } },
        {
          kind: 'or',
          nodes: [
            { kind: 'term', value: 'a' },
            { kind: 'term', value: 'b' },
          ],
        },
      ],
    });
    expect(parseSearchQuery('(to:a OR to:b) subject:(x y)')).toEqual({
      kind: 'and',
      nodes: [
        {
          kind: 'or',
          nodes: [
            { kind: 'term', value: 'to:a' },
            { kind: 'term', value: 'to:b' },
          ],
        },
        { kind: 'term', value: 'subject:(x y)' },
      ],
    });
  });

  it('rejects malformed input', () => {
    expect(() => parseSearchQuery('"open')).toThrow();
    expect(() => parseSearchQuery('(a b')).toThrow();
  });
});

describe('parseSearchQueryLenient', () => {
  const term = (value: string) => ({ kind: 'term', value });
  const words = (...values: string[]) => ({ kind: 'and', nodes: values.map(term) });

  it.each([
    ['foo OR', term('foo')],
    ['NOT', words()],
    ['a OR OR b', words('a', 'b')],
    ['a AND', term('a')],
    ['-', term('-')],
    ['- -', words('-', '-')],
    ['', words()],
    ['   ', words()],
    ['"open quote', words('open', 'quote')],
    ['(a b', words('a', 'b')],
    ['{a -b', words('a', 'b')],
    ['subject:(x y', words('subject:', 'x', 'y')],
  ])('searches %j as plain words', (query, expected) => {
    expect(parseSearchQueryLenient(query)).toEqual(expected);
  });

  it('parses well-formed input like parseSearchQuery', () => {
    const query = 'from:"Ann Lee" -is:read (a OR b)';
    expect(parseSearchQueryLenient(query)).toEqual(parseSearchQuery(query));
  });
});

describe('splitSearchTerm', () => {
  it('splits operator and words', () => {
    expect(splitSearchTerm('FROM:"Ann Lee"')).toEqual({ field: 'from', words: ['Ann Lee'] });
    expect(splitSearchTerm('subject:(a "b c")')).toEqual({ field: 'subject', words: ['a', 'b c'] });
    expect(splitSearchTerm('"a:b c"')).toEqual({ field: null, words: ['a:b c'] });
    expect(splitSearchTerm('word')).toEqual({ field: null, words: ['word'] });
  });
});

describe('matchSearchTerm', () => {
  it('matches address fields by name or address, case-insensitively', () => {
    expect(matches('from:canva.com')).toBe(true);
    expect(matches('from:"ann lee"')).toBe(true);
    expect(matches('from:bob')).toBe(false);
    expect(matches('to:me@biz.test cc:bob')).toBe(true);
    expect(matches('bcc:bob')).toBe(false);
  });

  it('matches subject, plain words against subject or sender, and OR/NOT', () => {
    expect(matches('subject:(report quarterly)')).toBe(true);
    expect(matches('subject:invoice')).toBe(false);
    expect(matches('"quarterly report"')).toBe(true);
    expect(matches('ann')).toBe(true);
    expect(matches('bob')).toBe(false);
    expect(matches('from:nobody OR subject:report')).toBe(true);
    expect(matches('-from:canva')).toBe(false);
  });

  it('compares dates', () => {
    expect(matches('after:2026/06/01 before:2026-07-01')).toBe(true);
    expect(matches('after:2026/06/16')).toBe(false);
    expect(matches('before:2026/06/15')).toBe(false);
    expect(matches('newer_than:7d')).toBe(true);
    expect(matches('older_than:7d')).toBe(false);
  });

  it('is unknown for missing fields and unsupported terms', () => {
    const indexed = { date: message.date, subject: 'Hello' };
    expect(matches('to:me', indexed)).toBeNull();
    expect(matches('ann', indexed)).toBeNull();
    expect(matches('hello', indexed)).toBe(true);
    expect(matches('filename:x.pdf')).toBeNull();
    expect(matches('after:soon')).toBeNull();
    expect(matches('has:attachment')).toBe(false);
  });
});
