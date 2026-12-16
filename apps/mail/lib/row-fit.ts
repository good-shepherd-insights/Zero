/** Whether a row shows its optional parts. `needed` is the row's full width, measured while they show. */
export type RowFit = { key: string; fits: boolean; needed: number };

/**
 * One measurement of a row. `key` names its content: new content is shown in full first, so the
 * next measurement re-learns the width it needs. Returns `prev` when nothing changed.
 */
export function fitStep(prev: RowFit, key: string, client: number, scroll: number): RowFit {
  const needed = prev.fits ? scroll : prev.needed;
  const next =
    key !== prev.key && !prev.fits
      ? { key, fits: true, needed: prev.needed }
      : { key, fits: client >= needed, needed };
  return next.key === prev.key && next.fits === prev.fits && next.needed === prev.needed ? prev : next;
}
