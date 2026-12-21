// Carries recent builds' /assets into this build, so a page loaded from the previous version still
// finds its scripts while a deploy spreads (Cloudflare serves each version only its own files).
// Run in the app folder between build and deploy. Usage: node keep-assets.mjs <env>
// Window: package.json config.keepAssetsDays. Store: <git common dir>/deploy-assets/<env>, shared by worktrees.
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';

const env = process.argv[2];
const days = JSON.parse(readFileSync('package.json', 'utf8')).config?.keepAssetsDays;
if (!env || !(days > 0))
  throw new Error('usage: node keep-assets.mjs <env>, with config.keepAssetsDays in package.json');
const build = 'build/client/assets';
const store = join(
  resolve(execFileSync('git', ['rev-parse', '--git-common-dir'], { encoding: 'utf8' }).trim()),
  'deploy-assets',
  env,
);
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
