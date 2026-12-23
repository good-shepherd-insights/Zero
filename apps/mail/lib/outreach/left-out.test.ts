import { leftOutNotice, nameList } from './left-out';
import { expect, it } from 'vitest';

it('names up to four people, and counts the rest of more', () => {
  const names = ['Ann', 'Bo', 'Cy', 'Dee', 'Eve'];
  expect(nameList(names.slice(0, 1))).toBe('Ann');
  expect(nameList(names.slice(0, 4))).toBe('Ann, Bo, Cy, and Dee');
  expect(nameList(names)).toBe('Ann, Bo, Cy, and 2 others');
});

it('keeps the "Email sent" notice open only when someone was left out', () => {
  expect(leftOutNotice({ leftOut: [] })).toEqual({});
  // An app newer than the server.
  expect(leftOutNotice({})).toEqual({});
  expect(leftOutNotice({ leftOut: ['lee@example.com'] })).toMatchObject({
    description: expect.stringContaining('lee@example.com'),
    duration: Infinity,
  });
});
