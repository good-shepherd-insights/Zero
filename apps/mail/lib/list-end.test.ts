import { describe, expect, it } from 'vitest';
import { listEnd } from './list-end';

const folder = { page: { older: true }, hasMore: false, empty: false, plain: true, app: 'Outlook' };
const search = { ...folder, page: { incomplete: true, older: true }, plain: false };

describe('the end of the mail list', () => {
  it('says that a folder has older mail elsewhere', () => {
    expect(listEnd(folder)).toBe('older');
    expect(listEnd({ ...folder, page: {} })).toBeNull();
  });

  it('says nothing of older mail in a filtered or searched list, or before the last page', () => {
    expect(listEnd({ ...folder, plain: false })).toBeNull();
    expect(listEnd({ ...folder, hasMore: true })).toBeNull();
    expect(listEnd({ ...search, hasMore: true })).toBeNull();
    expect(listEnd({ ...folder, page: undefined })).toBeNull();
  });

  it('says that a search stopped early, whether or not it found something', () => {
    expect(listEnd(search)).toBe('moreMatches');
    expect(listEnd({ ...search, empty: true })).toBe('unfinished');
  });

  it('names no app for a provider that has none', () => {
    expect(listEnd({ ...search, app: undefined })).toBe('moreMatches');
    expect(listEnd({ ...search, app: undefined, empty: true })).toBeNull();
    expect(listEnd({ ...folder, app: undefined })).toBeNull();
  });
});
