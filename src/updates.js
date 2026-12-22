// SPDX-License-Identifier: MIT
/** @file Knocknock read-only image version checks against GHCR. */

/** @typedef {{version?:string, revision?:string|null, repository?:string|null}} BuildInfo */
'use strict';
const fs = require('node:fs');
const file = require('node:path').join(__dirname, '..', 'build.json');
const meta = fs.existsSync(file) ? require(file) : { version: require('../package.json').version };
const installed = {
  version: meta.version,
  revision: meta.revision || null,
  created: meta.created || null,
  architecture: process.arch === 'x64' ? 'amd64' : process.arch,
  repository: meta.repository || null,
};
const semver = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sha = /^[0-9a-f]{40}$/;
/**
 * Compare numeric versions and distinguish revisions of the same version.
 * @param {BuildInfo} local
 * @param {BuildInfo} remote
 * @returns {string} Admin overview status.
 */
function compare(local, remote) {
  if (!local.revision) return 'local';
  if (!remote.version || !remote.revision) return 'unknown';
  const a = local.version.split('.').map(Number),
    b = remote.version.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (b[i] > a[i]) return 'available';
    if (b[i] < a[i]) return 'ahead';
  }
  return local.revision === remote.revision ? 'current' : 'different';
}
/**
 * Read version annotations from the latest multi-platform image index.
 * @param {string} repository - Lowercase owner/image.
 * @param {typeof fetch} [request] - Injectable transport for offline tests.
 * @returns {Promise<BuildInfo>} Empty metadata if annotations are unusable.
 */
async function latest(repository, request = fetch) {
  if (!/^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*$/.test(repository)) throw Error('Invalid image repository');
  const signal = AbortSignal.timeout(8000);
  async function json(path, headers = {}) {
    const response = await request('https://ghcr.io/' + path, { headers, signal, redirect: 'error' });
    if (!response.ok) throw Error('Registry HTTP ' + response.status);
    return response.json();
  }
  const { token } = await json('token?service=ghcr.io&scope=repository:' + repository + ':pull');
  if (!token) throw Error('Missing registry token');
  const index = await json('v2/' + repository + '/manifests/latest', {
    Authorization: 'Bearer ' + token,
    Accept:
      'application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json',
  });
  const annotations = index.annotations || {};
  const version = annotations['org.opencontainers.image.version'];
  const revision = annotations['org.opencontainers.image.revision'];
  if (!semver.test(version) || !sha.test(revision)) return {};
  return { version, revision };
}
/**
 * Share pending lookups and cache results. Forced checks still have a cooldown.
 * @param {BuildInfo} build
 * @param {Function} lookup - Fetch metadata for a repository.
 * @param {() => number} [clock] - Epoch milliseconds.
 * @returns {(force?:boolean) => Promise<object>} Status lookup function.
 */
function checker(build, lookup, clock = Date.now) {
  let last, pending;
  return async function check(force = false) {
    if (!build.repository || !build.revision) return { status: 'local' };
    // Retry registry failures sooner than successful lookups.
    const ttl = force ? 30000 : last?.status === 'error' ? 300000 : 21600000;
    if (last && clock() - last.checked < ttl) return last;
    if (pending) return pending;
    pending = Promise.resolve()
      .then(() => lookup(build.repository))
      .then((remote) => ({
        status: compare(build, remote),
        remote,
        checked: clock(),
      }))
      .catch(() => ({ status: 'error', checked: clock() }))
      .finally(() => {
        pending = null;
      });
    last = await pending;
    return last;
  };
}
module.exports = { installed, latest, compare, checker, check: checker(installed, latest) };
