// Carries recent builds' /assets into this build, so a page loaded from the previous version still
// finds its scripts while a deploy spreads (Cloudflare serves each version only its own files).
// Run in the app folder between build and deploy. Usage: node keep-assets.mjs <env>
// Window: package.json config.keepAssetsDays. Store: <KEEP_ASSETS_STORE or config.keepAssetsStore>/<package name>/<env>,
// outside the checkout so every clone and worktree on the machine shares it (a leading ~ is the home folder).
// config.assetsMaxFiles / assetsMaxFileBytes: Cloudflare's per-version limits (Free plan: 20,000 files,
// 25 MiB a file), https://developers.cloudflare.com/workers/platform/limits/#static-assets
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const env = process.argv[2];
const { name, config = {} } = JSON.parse(readFileSync('package.json', 'utf8'));
const { keepAssetsDays: days, assetsMaxFiles, assetsMaxFileBytes } = config;
const base = process.env.KEEP_ASSETS_STORE || config.keepAssetsStore;
if (!env || !name || !base || !(days > 0) || !(assetsMaxFiles > 0) || !(assetsMaxFileBytes > 0))
  throw new Error(
    'usage: node keep-assets.mjs <env>, with name, config.keepAssetsStore (or KEEP_ASSETS_STORE), keepAssetsDays, assetsMaxFiles and assetsMaxFileBytes in package.json',
  );
const build = 'build/client/assets';
const store = join(base.replace(/^~(?=\/|$)/, homedir()), name, env);
mkdirSync(store, { recursive: true });
const files = (dir) =>
  readdirSync(dir, { recursive: true }).filter((f) => statSync(join(dir, f)).isFile());

const fresh = files(build);
const cutoff = Date.now() - days * 86_400_000;
let kept = 0;
for (const f of files(store)) {
  if (statSync(join(store, f)).mtimeMs < cutoff) rmSync(join(store, f));
  else if (!existsSync(join(build, f))) cpSync(join(store, f), join(build, f)), kept++;
}
// Only this build's files go in (new mtime), so carried ones still age out.
for (const f of fresh) cpSync(join(build, f), join(store, f));
console.log(`keep-assets ${env}: ${fresh.length} new, ${kept} kept from the last ${days} days`);

// The whole upload (build/client) counts, not only /assets.
const all = files('build/client');
const big = all.filter((f) => statSync(join('build/client', f)).size > assetsMaxFileBytes);
if (all.length > assetsMaxFiles || big.length)
  throw new Error(
    `keep-assets ${env}: over Cloudflare's limits, ${all.length} files (max ${assetsMaxFiles})` +
      (big.length ? `, over ${assetsMaxFileBytes} bytes: ${big.join(', ')}` : '') +
      `. Lower keepAssetsDays or empty ${store}.`,
  );
