// node --test scripts/keep-assets.test.mjs
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';

const script = new URL('./keep-assets.mjs', import.meta.url).pathname;

test('carries recent files forward, drops old ones, stores only the new build', () => {
  const app = mkdtempSync(join(tmpdir(), 'keep-assets-'));
  const run = () => execFileSync('node', [script, 'dev'], { cwd: app, encoding: 'utf8' });
  const config = {
    keepAssetsStore: join(app, 'store'),
    keepAssetsDays: 7,
    assetsMaxFiles: 100,
    assetsMaxFileBytes: 1000,
  };
  const setConfig = (c) =>
    writeFileSync(join(app, 'package.json'), JSON.stringify({ name: '@x/app', config: c }));
  setConfig(config);
  const assets = join(app, 'build/client/assets');
  const build = (...names) => {
    rmSync(assets, { recursive: true, force: true });
    mkdirSync(join(assets, 'icons'), { recursive: true });
    for (const n of names) writeFileSync(join(assets, n), n);
  };
  const store = join(app, 'store/@x/app/dev');

  build('a-1.js', 'icons/x.svg');
  run();
  build('a-2.js', 'icons/x.svg');
  const old = new Date(Date.now() - 8 * 86_400_000);
  writeFileSync(join(store, 'gone-0.js'), '');
  utimesSync(join(store, 'gone-0.js'), old, old);
  run();
  assert.ok(existsSync(join(assets, 'a-1.js')), 'previous build file carried forward');
  assert.ok(!existsSync(join(assets, 'gone-0.js')), 'file past the window not carried');
  assert.ok(!existsSync(join(store, 'gone-0.js')), 'file past the window removed from the store');

  // a-1.js was carried, not rebuilt: its stored age must not reset, or it never expires.
  const sixDays = new Date(Date.now() - 6 * 86_400_000);
  utimesSync(join(store, 'a-1.js'), sixDays, sixDays);
  build('a-2.js');
  run();
  assert.ok(
    statSync(join(store, 'a-1.js')).mtimeMs < Date.now() - 5 * 86_400_000,
    'carried file keeps its age',
  );
  utimesSync(join(store, 'a-1.js'), old, old);
  build('a-3.js');
  run();
  assert.ok(!existsSync(join(assets, 'a-1.js')), 'carried file still ages out');
  assert.ok(existsSync(join(assets, 'a-2.js')));

  setConfig({ ...config, assetsMaxFiles: 1 });
  assert.throws(run, /over Cloudflare's limits, 3 files \(max 1\)/);
  setConfig(config);
  writeFileSync(join(assets, 'huge.js'), 'x'.repeat(1001));
  assert.throws(run, /over 1000 bytes: assets\/huge\.js/);
  rmSync(app, { recursive: true });
});
