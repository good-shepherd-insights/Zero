import { worthADraft } from './draft-content';
import { expect, it } from 'vitest';

const blank = { to: [], cc: [], bcc: [], subject: '', attachments: [], text: '' };
const worth = (now: object, opened: object = {}) =>
  worthADraft({ ...blank, ...now }, { ...blank, ...opened });

it.each([
  ['text', { text: 'Hi' }],
  ['a subject', { subject: 'Visit' }],
  ['a recipient', { to: ['bo@x.test'] }],
  ['someone in Bcc', { bcc: ['bo@x.test'] }],
  ['a file', { attachments: [new File(['x'], 'a.txt')] }],
])('is with only %s', (_, now) => {
  expect(worth(now)).toBe(true);
});

it('is not as it opened: blank, a reply, or a link that filled it in', () => {
  const reply = { to: ['bo@x.test'], subject: 'Re: Hi' };
  const link = { ...reply, text: 'Hello from a link' };
  expect(worth({ text: ' \n' })).toBe(false);
  expect(worth(reply, reply)).toBe(false);
  expect(worth(link, link)).toBe(false);
  expect(worth({ ...link, to: ['al@x.test'] }, link)).toBe(true);
});
