import { mailboxOf } from './send-from';
import { expect, it } from 'vitest';

const known = {
  connections: [
    { id: 'shop', email: 'shop@x.test' },
    { id: 'home', email: 'home@x.test' },
  ],
  aliases: [{ email: 'home@x.test' }, { email: 'me@x.test' }],
  open: { id: 'home', email: 'home@x.test' },
};

it('is the mailbox the From address belongs to, not the open one', () => {
  expect(mailboxOf('Ann <Shop@x.test>', known)).toBe('shop');
  expect(mailboxOf('home@x.test', known)).toBe('home');
  expect(mailboxOf('Ann (me) <me@x.test>', known)).toBe('home');
});

it('is none for an address of no mailbox here, so the open one never sends for it', () => {
  // `service@` was the removed mailbox's; the open one's addresses may not be read yet.
  expect(mailboxOf('service@x.test', known)).toBeUndefined();
  expect(mailboxOf('me@x.test', { ...known, aliases: [] })).toBeUndefined();
  expect(mailboxOf('', known)).toBeUndefined();
  // A reply sent before its mailbox loads.
  expect(mailboxOf('Ann <>', { reply: true })).toBeUndefined();
});

it('knows the open mailbox by its own address before the lists are read', () => {
  const { open } = known;
  expect(mailboxOf('Ann <Home@x.test>', { open, aliases: [] })).toBe('home');
  expect(mailboxOf('shop@x.test', { open, aliases: [] })).toBeUndefined();
});

it('answers from the open mailbox, where the conversation is, by an address that has its own', () => {
  const alias = { ...known, aliases: [{ email: 'home@x.test' }, { email: 'shop@x.test' }] };
  expect(mailboxOf('shop@x.test', alias)).toBe('shop');
  expect(mailboxOf('shop@x.test', { ...alias, reply: true })).toBe('home');
  // Not one of the open mailbox's: no other mailbox answers in its place.
  expect(mailboxOf('shop@x.test', { ...known, reply: true })).toBeUndefined();
});
