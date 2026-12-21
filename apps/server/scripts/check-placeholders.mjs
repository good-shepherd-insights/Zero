// Deploy guard: fails while a wrangler env still names a resource not made yet (PLACEHOLDER),
// listing each, so a half-set-up environment never deploys. Usage: check-placeholders.mjs <env>
import { unstable_readConfig } from 'wrangler';

export const PLACEHOLDER = 'CREATE-BEFORE-DEPLOY';

/** Paths of every string in `value` that still holds the placeholder. */
export const placeholdersIn = (value, path = '') => {
  if (typeof value === 'string') return value.includes(PLACEHOLDER) ? [`${path}: ${value}`] : [];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) =>
    placeholdersIn(item, path ? `${path}.${key}` : key),
  );
};

if (process.argv[1] === import.meta.filename) {
  const env = process.argv[2];
  if (!env) throw new Error('usage: check-placeholders.mjs <wrangler env>');
  const config = unstable_readConfig({
    config: new URL('../wrangler.jsonc', import.meta.url).pathname,
    env,
  });
  const found = placeholdersIn(config);
  if (found.length) {
    console.error(`${env} names resources not made yet:\n${found.join('\n')}`);
    process.exit(1);
  }
}
