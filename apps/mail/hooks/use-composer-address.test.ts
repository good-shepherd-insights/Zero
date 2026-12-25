// @vitest-environment happy-dom
import { ThreadPreview } from '@/components/ai-chat/tool-results';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { useOpenThread } from './use-composer-address';

vi.mock('@/hooks/use-threads', () => ({
  useThread: () => ({ data: { latest: { sender: { name: 'A' }, subject: 'S', tags: [] } } }),
}));
vi.mock('../components/mail/mail-list', () => ({ MailLabels: () => null }));

let root: Root, address: string;
/** The page at an address; `address` is what it says once something was opened. */
const show = (searchParams: string, children: ReactNode) => {
  address = searchParams;
  const page = {
    searchParams,
    onUrlUpdate: (update: { queryString: string }) => void (address = update.queryString.slice(1)),
    children,
  };
  act(() => root.render(createElement(NuqsTestingAdapter, page)));
};
const settled = () => act(() => new Promise((resolve) => setTimeout(resolve, 100)));
const open = async (from: string, ...to: Parameters<ReturnType<typeof useOpenThread>>) => {
  let openThread: ReturnType<typeof useOpenThread>;
  const Page = () => ((openThread = useOpenThread()), null);
  show(from, createElement(Page));
  act(() => openThread(...to));
  await settled();
  return address;
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(() => act(() => root.unmount()));

it('an email opened from the chat does not get the draft of the one before it', async () => {
  show(
    'threadId=a&mode=reply&activeReplyId=a1&draftId=d',
    createElement(ThreadPreview, { threadId: 'b' }),
  );
  act(() => document.querySelector('button')!.click());
  await settled();
  expect(address).toBe('threadId=b');
});

it('opens and closes an email with nothing left of the composer', async () => {
  expect(await open('threadId=a&mode=reply&activeReplyId=a1&draftId=d', 'b')).toBe('threadId=b');
  expect(await open('threadId=a&mode=reply&activeReplyId=a1&draftId=d', null)).toBe('');
  expect(await open('isComposeOpen=true&to=x&draftId=d', 'b')).toBe('threadId=b');
});

it('keeps a reply being written when its own email is opened again', async () => {
  const writing = 'threadId=a&mode=reply&activeReplyId=a1&draftId=d';
  expect(await open(writing, 'a')).toBe(writing);
});

it('opens an email ready to answer, without the draft of another', async () => {
  expect(await open('threadId=a&draftId=d', 'b', { mode: 'forward', activeReplyId: 'b1' })).toBe(
    'threadId=b&mode=forward&activeReplyId=b1',
  );
});
