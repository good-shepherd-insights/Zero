// Deploy gate: an environment deploys only from its own branch, clean and equal to the pushed copy.
// Promotion is a merge: local -> staging -> production. Usage: node scripts/deploy-branch.mjs <env>
import { execFileSync } from 'node:child_process';

const BRANCH_OF = { dev: 'local', staging: 'staging', production: 'production' };

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const env = process.argv[2];
const branch = BRANCH_OF[env];
const fail = (why) => {
  console.error(`deploy ${env}: ${why}`);
  process.exit(1);
};

if (!branch) fail(`unknown environment; one of ${Object.keys(BRANCH_OF).join(', ')}`);
if (git('branch', '--show-current') !== branch) fail(`check out ${branch} first`);
if (git('status', '--porcelain')) fail('commit or set aside uncommitted changes first');
git('fetch', '--quiet', 'origin', branch);
if (git('rev-parse', 'HEAD') !== git('rev-parse', `origin/${branch}`))
  fail(`HEAD is not origin/${branch}; push or pull first`);
console.log(`deploy ${env}: from ${branch} at ${git('rev-parse', '--short', 'HEAD')}`);
