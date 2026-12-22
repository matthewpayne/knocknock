// SPDX-License-Identifier: MIT
/** @file Knocknock release and registry checks with a fake transport and clock. */
'use strict';
const assert = require('node:assert/strict');
const { version } = require('../scripts/release');
const { compare, latest, checker } = require('../src/updates');
// No registry credentials or outbound requests are required.
/** Exercise comparison, registry metadata parsing, request sharing and cache expiry. */
async function tests() {
  const local = { repository: 'example/knocknock', version: '2.1.9', revision: 'a'.repeat(40) };
  const remote = { version: '2.1.10', revision: 'b'.repeat(40) };
  assert.equal(version('2.1.0', 0), '2.1.0');
  assert.equal(version('2.1.0', 10), '2.1.10');
  assert.equal(version('3.0.0', 1), '3.0.1');
  assert.throws(() => version('2.1', 1));
  assert.equal(compare(local, local), 'current');
  assert.equal(compare(local, remote), 'available');
  assert.equal(compare(remote, local), 'ahead');
  assert.equal(compare(local, { ...local, revision: remote.revision }), 'different');
  assert.equal(compare(local, {}), 'unknown');
  // The stub checks that the registry client refuses redirects.
  let requests = 0;
  const mock = async (url, init) => {
    assert.equal(init.redirect, 'error');
    assert(url.startsWith('https://ghcr.io/'));
    requests++;
    if (url.includes('/token?')) return { ok: true, json: async () => ({ token: 'test' }) };
    assert.equal(init.headers.Authorization, 'Bearer test');
    assert.equal(url, 'https://ghcr.io/v2/example/knocknock/manifests/latest');
    return {
      ok: true,
      json: async () => ({
        annotations: {
          'org.opencontainers.image.version': remote.version,
          'org.opencontainers.image.revision': remote.revision,
        },
      }),
    };
  };
  let now = 0;
  const check = checker(
    local,
    (repo) => latest(repo, mock),
    () => now,
  );
  const [a, b] = await Promise.all([check(), check()]);
  assert.equal(a.status, 'available');
  assert.deepEqual(a.remote, remote);
  assert.equal(a, b);
  await check(true);
  assert.equal(requests, 2);
  now += 31000;
  await check();
  assert.equal(requests, 2);
  await check(true);
  assert.equal(requests, 4);
  // Advance through the ordinary six-hour cache lifetime.
  now += 21600000;
  await check();
  assert.equal(requests, 6);
  const offline = checker(local, async () => {
    throw Error('Offline');
  });
  assert.equal((await offline()).status, 'error');
  assert.equal((await checker({}, mock)()).status, 'local');
  await assert.rejects(latest('../bad', mock));
  console.log('Version and registry checks passed');
}
tests().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
