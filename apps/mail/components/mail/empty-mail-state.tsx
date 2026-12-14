/** An empty folder keeps the normal list layout: one quiet line, and a way out of a filter. */
export function EmptyMailState({
  filtered,
  onClearFilters,
}: {
  filtered: boolean;
  onClearFilters: () => void;
}) {
  return (
    <p className="text-muted-foreground w-full px-4 py-3 text-sm dark:text-white/50">
      {filtered ? (
        <>
          No matching mail.{' '}
          <button className="underline" onClick={onClearFilters}>
            Clear filters
          </button>
        </>
      ) : (
        'No mail here yet.'
      )}
    </p>
  );
}
