import { mailboxLabels } from './mailbox-label';
import { expect, test } from 'vitest';

test('labels each mailbox by the part that differs', () => {
  expect(mailboxLabels(['ann@shop.com', 'ann@cafe.com'])).toEqual(['shop.com', 'cafe.com']);
  expect(mailboxLabels(['ann@shop.com', 'bob@shop.com', 'ann@cafe.com'])).toEqual([
    'ann',
    'bob',
    'cafe.com',
  ]);
  expect(mailboxLabels(['ann@shop.com', 'ann@shop.com'])).toEqual(['ann@shop.com', 'ann@shop.com']);
});
