/**
 * Stand-ins for dependencies of `agents` and `ai` that this app never calls, swapped in by
 * wrangler.jsonc "alias" to keep them out of the worker bundle (startup time and size).
 * Each throws on first use, so a code path that starts needing one fails loudly, not silently.
 */
export const unavailable = (what: string) =>
  new Error(`${what} is not bundled in this worker; remove its alias in wrangler.jsonc to use it`);

export class Unavailable {
  constructor() {
    throw unavailable(new.target.name);
  }
  /** Error-class checks (`X.isInstance(error)`) never match: nothing here is ever thrown. */
  static isInstance(_value: unknown) {
    return false;
  }
}
