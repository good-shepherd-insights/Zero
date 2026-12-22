/**
 * A code file failed to load: a tab opened before a deploy asks for a file that's gone, or a page
 * loaded during a deploy reaches an edge still on the old version for a while. Reload, waiting
 * 0s, 5s, then 10s before each try. After 3 tries in a minute a page that shows something stops,
 * so a truly broken build can't take it away over and over; a blank page tries on every 15s. Text
 * being typed (a composer, a reply, a field) is never thrown away: it doesn't reload then, also if
 * the typing starts while a reload waits. Returns false when it won't reload. root.tsx inlines
 * this source into the HTML, so it uses no imports or outside names.
 */
export function reloadForNewBuild() {
  const page = window as Window & { reloadingForNewBuild?: boolean };
  if (page.reloadingForNewBuild) return true; // many files fail at once: one reload
  const typing = () =>
    Array.from(
      document.querySelectorAll<HTMLElement>(
        '[contenteditable="true"], textarea, input:is(:not([type]), [type="text"], [type="email"], [type="tel"], [type="url"], [type="number"], [type="password"])',
      ),
    ).some((field) => ('value' in field ? String(field.value) : field.textContent)?.trim());
  const now = Date.now();
  const uncounted = [now, now, now]; // storage blocked or full: go at the slow pace
  let tries = uncounted;
  try {
    tries = (JSON.parse(sessionStorage.getItem('chunkReloads') ?? '[]') as number[]).filter(
      (at) => now - at < 60_000,
    );
  } catch {}
  const stop = () => typing() || (tries.length >= 3 && !!document.body?.innerText.trim());
  if (stop()) return false;
  try {
    sessionStorage.setItem('chunkReloads', JSON.stringify([...tries, now]));
  } catch {
    tries = uncounted;
  }
  page.reloadingForNewBuild = true;
  setTimeout(
    () => {
      if (!stop()) return page.location.reload();
      page.reloadingForNewBuild = false; // a later failure can try again
    },
    Math.min(tries.length, 3) * 5_000,
  );
  return true;
}

/** Browsers' messages for a code file that failed to load (Chrome, Safari, Firefox). */
export const isStaleBuildError = (error: unknown) =>
  error instanceof Error &&
  /dynamically imported module|importing a module script failed|error loading dynamically imported/i.test(
    error.message,
  );
