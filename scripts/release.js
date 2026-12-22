// SPDX-License-Identifier: MIT
/** @file Knocknock image version calculation from first-parent Git history. */
'use strict';
// Run on a full checkout in Actions. Never commits back to the repository.
const { execFileSync } = require('node:child_process');
/** Read Git output from the current checkout without invoking a shell. */
function git(...args) {
  return execFileSync('git', args, { encoding: 'utf8' }).trim();
}
/**
 * Increment the patch component by the first-parent commit count.
 * @param {string} base - Numeric major.minor.patch.
 * @param {number} count - Non-negative safe integer.
 * @returns {string} Image version.
 * @throws {Error} On an invalid version or count.
 */
function version(base, count) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(base);
  if (!match || !Number.isSafeInteger(count) || count < 0)
    throw Error('Invalid base version or commit count');
  return match[1] + '.' + match[2] + '.' + (Number(match[3]) + count);
}
/**
 * Count first-parent commits since the last package version change.
 * @returns {string} Version for HEAD, independent of uncommitted edits.
 * @throws {Error} If history is shallow or the anchor cannot be found.
 */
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
