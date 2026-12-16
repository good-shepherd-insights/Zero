import { fitStep, type RowFit } from './row-fit';
import { describe, expect, it } from 'vitest';

describe('row fit', () => {
  const start: RowFit = { key: 'two products', fits: true, needed: 0 };

  it('shows everything while the row fits and learns the width it needs', () => {
    expect(fitStep(start, 'two products', 900, 840)).toEqual({ key: 'two products', fits: true, needed: 840 });
  });

  it('hides optional parts when narrow and brings them back only at the learned width', () => {
    const narrow = fitStep(start, 'two products', 820, 840);
    expect(narrow.fits).toBe(false);
    // hidden parts shrink scrollWidth; the learned width still decides
    expect(fitStep(narrow, 'two products', 830, 400).fits).toBe(false);
    expect(fitStep(narrow, 'two products', 840, 400).fits).toBe(true);
  });

  it('re-measures a longer list while the row was fitting, and hides the pitches', () => {
    const fitting = fitStep(start, 'two products', 900, 840);
    const longer = fitStep(fitting, 'three products', 900, 1130);
    expect(longer).toEqual({ key: 'three products', fits: false, needed: 1130 });
  });

  it('shows a new list in full before measuring it when pitches were hidden', () => {
    const hidden = fitStep(start, 'two products', 820, 840);
    const shown = fitStep(hidden, 'one product', 820, 400);
    expect(shown.fits).toBe(true);
    expect(fitStep(shown, 'one product', 820, 520)).toEqual({ key: 'one product', fits: true, needed: 520 });
  });

  it('returns the same state when nothing changed, so a resize cannot loop renders', () => {
    const fitting = fitStep(start, 'two products', 900, 840);
    expect(fitStep(fitting, 'two products', 950, 840)).toBe(fitting);
  });
});
