'use strict';
// Run on a full checkout in Actions. Never commits back to the repository.
const { execFileSync } = require('node:child_process');
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}
function version(base, count) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(base);
  if (!match || !Number.isSafeInteger(count) || count < 0)
    throw Error('Invalid base version or commit count');
  return match[1] + '.' + match[2] + '.' + (Number(match[3]) + count);
}
function current() {
  if (git('rev-parse', '--is-shallow-repository') !== 'false') throw Error('Full git history required');
  const base = JSON.parse(git('show', 'HEAD:package.json')).version;
  const anchor = git(
    'log',
    '-1',
    '--first-parent',
    '--format=%H',
    '-G',
    '^[[:space:]]*"version"[[:space:]]*:',
    '--',
    'package.json',
  );
  if (!anchor) throw Error('Unable to find the package version change');
  return version(base, Number(git('rev-list', '--first-parent', '--count', anchor + '..HEAD')));
}
if (require.main === module) console.log(current());
module.exports = { version, current };
