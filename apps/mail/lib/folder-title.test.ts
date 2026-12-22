import { describe, expect, it } from 'vitest';
import { folderTitle } from './folder-title';

const labels = [{ id: 'F_JOBS', name: 'Jobs' }];

describe('the heading over the list', () => {
  it("names the person's own folder, never its id", () => {
    expect(folderTitle('F_JOBS', labels)).toBe('Jobs');
  });

  it('stays empty until the folders are loaded', () => {
    expect(folderTitle('F_JOBS', [])).toBe('');
  });

  it('keeps the name of a standard folder', () => {
    expect(folderTitle('inbox', labels)).toBe('Inbox');
  });
});
