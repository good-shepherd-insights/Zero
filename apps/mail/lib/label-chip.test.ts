import { labelChipClick } from './label-chip';
import { expect, test } from 'vitest';

test('a label chip filters by the label itself, whatever its name holds', () => {
  for (const label of [
    { id: 'Label_7', name: 'Client Deliverables' },
    { id: 'Label_8', name: 'Bob\'s "VIP" list' },
  ]) {
    expect(labelChipClick(label, 'filter', [])).toEqual({ labels: [label.id] });
    expect(labelChipClick(label, 'filter', ['Other', label.id])).toEqual({ labels: ['Other'] });
  }
});

test('a label chip opens the folder where labels are folders, as the sidebar does', () => {
  const folder = { id: 'Office Relocation', name: 'Office Relocation' };
  expect(labelChipClick(folder, 'route', [])).toEqual({ open: '/mail/Office%20Relocation' });
  // A folder name is one path segment, whatever it holds.
  const odd = { id: 'Q1 #2 / 50%', name: 'Q1 #2 / 50%' };
  expect(labelChipClick(odd, 'route', [])).toEqual({ open: '/mail/Q1%20%232%20%2F%2050%25' });
});
