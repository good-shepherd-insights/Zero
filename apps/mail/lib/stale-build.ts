/**
 * A tab opened before a deploy asks for code files that no longer exist. Load the new build
 * instead of crashing; at most once per 10s, so a truly broken build can't reload forever.
 * Returns false when it won't reload.
 */
export function reloadForNewBuild() {
  const last = Number(sessionStorage.getItem('chunkReloadAt') ?? 0);
  if (Date.now() - last < 10_000) return false;
  sessionStorage.setItem('chunkReloadAt', String(Date.now()));
  window.location.reload();
  return true;
}

/** Browsers' messages for a code file that failed to load (Chrome, Safari, Firefox). */
export const isStaleBuildError = (error: unknown) =>
  error instanceof Error &&
  /dynamically imported module|importing a module script failed|error loading dynamically imported/i.test(
    error.message,
  );
