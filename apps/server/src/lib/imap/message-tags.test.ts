import type { ImapIndexStore, StoredMessage } from './imap-store';
import { describe, expect, it } from 'vitest';
import { messageTags } from './message-tags';

const store = {
  folder: (path: string) => ({ Drafts: { labelId: 'DRAFT' }, INBOX: { labelId: 'INBOX' } })[path],
  keywordLabel: () => undefined,
} as unknown as ImapIndexStore;
const message = (folder: string, flags: string[]) =>
  ({
    category: 'promotions',
    threadCategory: null,
    locations: [{ folder, uid: 1, flags, size: 1 }],
  }) as unknown as StoredMessage;
const ids = (m: StoredMessage) =>
  messageTags(store, m)
    .tags.map((tag) => tag.id)
    .sort();

describe('messageTags', () => {
  it('never counts a draft as unread or gives it an inbox category, by folder or by flag', () => {
    expect(messageTags(store, message('Drafts', []))).toMatchObject({ unread: false, draft: true });
    expect(ids(message('Drafts', []))).toEqual(['DRAFT']);
    expect(ids(message('INBOX', ['\\draft']))).toEqual(['DRAFT', 'INBOX']);
  });

  it('marks $Important mail, matching flags in any case', () => {
    expect(ids(message('INBOX', ['$important', '\\SEEN']))).toEqual([
      'CATEGORY_PROMOTIONS',
      'IMPORTANT',
      'INBOX',
    ]);
  });
});
