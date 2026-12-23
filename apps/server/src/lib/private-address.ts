/**
 * A page or request address safe to log or send to analytics. Links can carry their secret in the
 * path (an invite id, an unsubscribe token), so no route list is kept: a path segment stays only
 * when it reads as a written route word (`mail`, `inbox`, `danger-zone`); any other becomes
 * `:value`. Query and hash are always dropped. Shared with the app (package export).
 */
const ROUTE_WORD = /^[a-z]{1,24}(?:-[a-z]{1,24}){0,3}$/;

const privatePath = (path: string) =>
  path
    .split('/')
    .map((segment) => (segment === '' || ROUTE_WORD.test(segment) ? segment : ':value'))
    .join('/');

/** `url` is a whole address or a path; a whole one keeps its origin. */
export const privateAddress = (url: string) => {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${privatePath(parsed.pathname)}`;
  } catch {
    return privatePath(url.split(/[?#]/)[0] ?? '');
  }
};
