// SPDX-License-Identifier: MIT
/**
 * @file Knocknock portal integration scenarios on a loopback HTTP server.
 * The harness simulates the trusted listener role and client IP. Production selects
 * the listener by port and validates the proxy peer before calling the portal.
 */
'use strict';
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  http = require('node:http');
const crypto = require('node:crypto'),
  OTP = require('otpauth');

// #region Isolated storage and HTTP clients
const dir = (process.env.DATA_DIR = fs.mkdtempSync('portal-test-'));
process.env.ADMIN_CIDRS = '192.168.7.0/24';
process.env.ADMIN_ORIGIN = 'https://private.example.com:8442';
const publicOrigin = (process.env.PORTAL_ORIGIN = 'https://portal.example.com:8442');
const core = require('../src/app'),
  portal = require('../src/portal');
const lan = '192.168.7.15',
  ip = '198.51.100.2',
  mobile = '203.0.113.18';
const history = require('../src/audit');
const latest = () => history.summary().audit[0];
const route = core.engine(Date.now, portal.allowed, portal.store, history.record);
const bearer = crypto.randomBytes(32).toString('hex');
core.write('config', {
  ...core.read('config'),
  users: [{ name: 'agent', digest: core.hash(bearer), apps: ['media'] }],
});
portal.init();
const verify = (address, app = 'media') => route(true, 'GET', '/verify/' + app, {}, address)[0];
const server = http.createServer((req, res) => {
  const admin = req.headers.mode === 'admin';
  req.headers.host = new URL(admin ? process.env.ADMIN_ORIGIN : publicOrigin).host;
  return portal.handle(req, res, admin, req.headers.peer, 'test-traefik');
});
let url;
const cookies = {};
/** Create a simulated browser with a selected listener, IP and isolated cookie slot. */
function endpoint(mode, peer, which = mode) {
  const origin = mode === 'admin' ? process.env.ADMIN_ORIGIN : publicOrigin;
  return async function (action, params = {}, status = 200, override = {}) {
    const res = await fetch(url + '/portal', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-knock-ui': '1',
        origin,
        mode,
        peer,
        host: new URL(origin).host,
        'x-forwarded-proto': 'https',
        cookie: cookies[which] || '',
        ...override,
      },
      body: JSON.stringify({ action, ...params }),
    });
    const data = await res.json();
    assert.equal(res.status, status, action + ' ' + (data.error || res.status));
    const set = res.headers.get('set-cookie');
    if (set) {
      assert.match(set, /HttpOnly; Secure; SameSite=Lax/);
      cookies[which] = set.split(';')[0];
    }
    return data;
  };
}
const admin = endpoint('admin', lan),
  user = endpoint('public', ip),
  roam = endpoint('public', mobile);
// #endregion

// #region Portal scenarios
/** Simulate a user-verified ES256 authenticator with a fresh key and no attestation. */
function authenticator(origin) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const { x, y } = publicKey.export({ format: 'jwk' });
  const raw = crypto.randomBytes(32);
  const id = raw.toString('base64url');
  const sha = value => crypto.createHash('sha256').update(value).digest();
  const rp = sha(new URL(origin).hostname);
  let handle;
  return (challenge, userHandle = null, counter = 1, clientOrigin = origin, flags = 5) => {
    const type = userHandle ? 'webauthn.create' : 'webauthn.get';
    const client = Buffer.from(JSON.stringify({ type, challenge, origin: clientOrigin }));
    const response = { clientDataJSON: client.toString('base64url') };
    if (userHandle) {
      handle = userHandle;
      // CBOR none attestation with a 164-byte authData field, including the COSE key.
      response.attestationObject = Buffer.concat([
        Buffer.from('a363666d74646e6f6e656761747453746d74a068617574684461746158a4', 'hex'),
        rp, Buffer.from([0x45]), Buffer.alloc(20), Buffer.from([0, raw.length]), raw,
        Buffer.from('a5010203262001215820', 'hex'), Buffer.from(x, 'base64url'),
        Buffer.from('225820', 'hex'), Buffer.from(y, 'base64url'),
      ]).toString('base64url');
    } else {
      response.userHandle = handle;
      const data = Buffer.concat([rp, Buffer.from([flags, 0, 0, 0, counter])]);
      response.authenticatorData = data.toString('base64url');
      response.signature = crypto.sign('sha256', Buffer.concat([data, sha(client)]), privateKey)
        .toString('base64url');
    }
    return { id, rawId: id, type: 'public-key', response, clientExtensionResults: {} };
  };
}

/** Cookie recovery must rotate the original slot without granting network access. */
async function passkeyTests() {
  const sign = authenticator(publicOrigin);
  const guest = endpoint('public', mobile, 'fresh');
  await guest('registerOptions', { pin: '125764' }, 403);
  await user('registerOptions', { pin: '000000' }, 403);
  const options = await user('registerOptions', { pin: '125764' });
  assert.equal(options.rp.id, 'portal.example.com');
  assert.equal(options.authenticatorSelection.residentKey, 'required');
  const credential = sign(options.challenge, options.user.id);
  const registration = { challenge: options.challenge, credential };
  await guest('registerPasskey', registration, 403);
  await user('registerPasskey', registration);
  await user('registerPasskey', registration, 403);
  assert.equal((await user('state')).account.hasPasskey, true);
  const data = (await admin('state')).data;
  assert.equal(data.passkeys.length, 1);
  assert.ok(!JSON.stringify(data).includes(credential.id));
  const old = cookies.public;
  delete cookies.public;
  assert.equal((await roam('state')).account, null);
  const stale = await user('signInOptions');
  const clock = Date.now;
  try {
    Date.now = () => clock() + 121000;
    await user('signInPasskey', { challenge: stale.challenge, credential: sign(stale.challenge) }, 403);
  } finally { Date.now = clock; }
  const attempt = async () => {
    const { challenge } = await roam('signInOptions');
    return { challenge, credential: sign(challenge) };
  };
  const bad = await attempt();
  await roam('signInPasskey', { ...bad, credential: sign('wrong') }, 403);
  await roam('signInPasskey', bad, 403);
  for (const [origin, flags] of [['https://wrong.example.com', 5], [publicOrigin, 1]]) {
    const { challenge } = await attempt();
    await roam('signInPasskey', { challenge, credential: sign(challenge, null, 1, origin, flags) }, 403);
  }
  // Simulate policy changes between challenge issuance and verification.
  const saved = portal.store();
  const original = saved.devices.find(d => d.passkey);
  for (const change of [
    (s, u) => { u.enabled = false; },
    (s, u) => { u.policy = 'invite'; },
    s => { s.paused = true; },
    s => {
      s.daysMax = 1;
      s.devices.push({ ...original, id: 'other', digest: 'other', passkey: undefined });
    },
  ]) {
    const pending = await attempt();
    const s = portal.store();
    change(s, s.users.find(u => u.id === original.uid));
    core.write('portal', s);
    await roam('signInPasskey', pending, 403);
    core.write('portal', saved);
  }
  // A passkey outlives the cookie and reuses its slot even at the device limit.
  const expired = portal.store();
  expired.devices.find(d => d.passkey).until = Date.now() - 1;
  expired.daysMax = 1;
  core.write('portal', expired);
  const good = await attempt();
  await roam('signInPasskey', good);
  const recovered = portal.store();
  assert.equal(latest().method, 'Passkey');
  assert.equal(latest().previousIp, ip);
  assert.equal(latest().ip, mobile);
  assert.equal(recovered.devices.filter(d => d.uid === original.uid).length, 1);
  recovered.daysMax = saved.daysMax;
  core.write('portal', recovered);
  assert.notEqual(cookies.public, old);
  assert.equal((await guest('state', {}, 200, { cookie: old })).account, null);
  assert.equal((await roam('state')).account.expires, null);
  assert.equal(verify(ip), 403);
  assert.equal(verify(mobile), 403);
  await roam('signInPasskey', good, 403);
  await roam('signInPasskey', await attempt(), 403);
  await user('knock', { pin: '125764' });
  assert.equal(verify(ip), 204);
  return sign;
}

/** Only a signed-in administrator may see management network details. */
async function managementTests() {
  const original = process.env.ADMIN_CIDRS;
  const signedOut = endpoint('admin', lan, 'health-unsigned');
  assert.equal((await signedOut('state')).data, null);
  assert.ok(!JSON.stringify(await user('state')).includes('test-traefik'));
  const readHealth = async chain => (await admin('state', {}, 200, {'x-forwarded-for': chain})).data.management;
  try {
    const normal = await readHealth(lan);
    assert.equal(normal.client, lan);
    assert.equal(normal.proxy, 'test-traefik');
    assert.equal(normal.https, true);
    assert.equal(normal.forwardedCount, 1);
    assert.deepEqual(normal.matching, [original]);
    assert.deepEqual(normal.warnings, []);
    process.env.ADMIN_CIDRS = original + ',172.0.0.0/8,172.16.0.0/12,172.31.1.0/24,fd00::/48,fc00::/64,fc00::/6';
    const report = await readHealth(ip + ', ' + lan);
    assert.equal(report.forwardedCount, 2);
    assert.ok(!JSON.stringify(report).includes(ip));
    assert.deepEqual(report.warnings.map(w => w.range), ['172.0.0.0/8','172.16.0.0/12','fd00::/48','fc00::/6']);
    assert.match(report.warnings[0].message, /outside private/);
    assert.match(report.warnings[1].message, /Broad private/);
    await endpoint('admin', '172.32.0.1', 'admin')('state', {}, 403);
    await endpoint('admin', '192.168.8.1', 'admin')('state', {}, 403);
    const messages = [];
    const warn = console.warn;
    try {
      console.warn = (...args) => messages.push(args.join(' '));
      portal.init();
      process.env.ADMIN_CIDRS = 'bad-value';
      portal.init();
      process.env.ADMIN_CIDRS = '';
      portal.init();
    } finally { console.warn = warn; }
    assert.ok(messages.some(x => x.includes('172.0.0.0/8')));
    assert.ok(messages.some(x => x.includes('Invalid IP')));
    assert.ok(messages.some(x => x.includes('empty')));
    await admin('state', {}, 403);
  } finally { process.env.ADMIN_CIDRS = original; }
}
/** Migrate once, retain across restarts and keep searches and exports management-only. */
async function auditTests(password) {
  const local = endpoint('admin', '192.168.7.35', 'audit');
  const policy = (await admin('state')).data.auditSettings;
  assert.deepEqual(policy, { limit: 10000, days: 90, pageSize: 50, failures: true, renewals: true, debugRenewals: false });
  await local('auditPage', {}, 401);
  await local('auditExport', {}, 401);
  await local('clearAudit', { confirm: 'CLEAR', current: password }, 401);
  await user('auditExport', {}, 403);
  const at = Date.now() - 2000;
  const old = portal.store();
  old.audit = [{ at, event: 'knock', ip, who: 'Legacy' },
    { at: at - 91 * 86400000, event: 'login', ip, who: 'Expired' }];
  for (let n = 0; n < 2; n++) {
    core.write('portal', old);
    history.close();
    portal.init();
    assert.deepEqual(portal.store().audit, []);
    assert.equal((await admin('auditPage', { search: 'legacy' })).count, 1);
    assert.equal((await admin('auditPage', { search: 'Expired' })).count, 0);
  }
  await admin('auditSettings', { ...policy, days: 0 }, 400);
  await admin('auditPage', { from: at + 1, to: at }, 400);
  await admin('auditPage', { page: -1 }, 400);
  const limited = { ...policy, limit: 100, pageSize: 10 };
  await admin('auditSettings', limited);
  for (let i = 0; i < 105; i++)
    history.record('knock', ip, 'Example ' + i, { device: 'Tablet', pin: 'never-copy' });
  const filter = { search: 'tAbLeT', event: 'knock', outcome: 'success', from: at, to: at + 86400000 };
  const page = await admin('auditPage', { ...filter, page: 2 });
  assert.equal(page.total, 100);
  assert.equal(page.pages, 10);
  assert.equal(page.rows.length, 10);
  assert.equal(page.rows[0].who, 'Example 94');
  assert.ok(!JSON.stringify(page).includes('never-copy'));
  assert.equal((await admin('auditExport', filter)).rows.length, 100);
  assert.equal((await admin('state')).data.audit.length, 6);
  await local('login', { username: 'never-copy', password: 'never-copy' }, 401);
  const failed = await admin('auditPage', { outcome: 'failed' });
  assert.equal(failed.rows[0].event, 'loginFailed');
  assert.ok(!JSON.stringify(failed).includes('never-copy'));
  await admin('auditSettings', { ...limited, renewals: false, failures: false });
  history.close();
  portal.init();
  history.record('apiRenew', ip, 'test');
  await local('login', {}, 401);
  assert.equal(latest().event, 'auditSettings');
  await admin('auditSettings', policy);
  await local('login', { username: 'test', password });
  await local('clearAudit', { current: password }, 400);
  await local('clearAudit', { confirm: 'CLEAR', current: 'incorrect' }, 403);
  assert.ok((await local('auditPage')).total > 1);
  await local('clearAudit', { confirm: 'CLEAR', current: password });
  assert.equal((await local('auditPage')).total, 1);
  assert.equal(latest().event, 'auditCleared');
}

/** Public denial pages change the reply only. Never disclose rule names or accept raw HTML. */
async function denialTests() {
  const get = (peer, path = '/', headers = {}) => fetch(url + path, {
    headers: { peer, 'x-forwarded-proto': 'https', ...headers },
  });
  const settings = response => admin('denialSettings', { response, audit: true });
  const data = async () => (await admin('state')).data;
  const denied = { name: 'Internal list', scope: 'public', entries: '2001:db8:7::/48' };
  const visitor = '2001:db8:7::21';
  const page = {
    name: 'Office', status: 403, heading: '%site% · %status%',
    message: '%reason% · %ip% · %country% · %support% <script>unsafe</script>',
  };
  const guest = endpoint('admin', lan, 'anonymous');
  await guest('saveDenial', page, 401);
  await guest('previewDenial', page, 401);
  await guest('denialSettings', { response: 'stealth', audit: true }, 401);
  await admin('saveDenial', { ...page, status: 200 }, 400);
  await admin('saveDenial', { ...page, heading: '%secret%' }, 400);
  await admin('block', { ...denied, response: 'missing' }, 400);
  const preview = await admin('previewDenial', page);
  assert.match(preview.html, /192\.0\.2\.10/);
  assert.equal((await data()).denials.templates.length, 0);
  await admin('saveDenial', page);
  await admin('saveDenial', { ...page, name: 'Other', status: '404', heading: 'Sorry' });
  const [first, second] = (await data()).denials.templates;
  await admin('block', denied);
  const id = (await data()).blocks[0].id;
  assert.equal((await get(visitor)).status, 403);
  assert.equal(latest().event, 'portalDenied');
  assert.equal(latest().ip, visitor);
  assert.equal(latest().who, denied.name);
  const recorded = (await admin('auditPage', { event: 'portalDenied' })).count;
  await get(visitor);
  assert.equal((await admin('auditPage', { event: 'portalDenied' })).count, recorded);
  await admin('denialSettings', { response: 'standard', audit: false });
  assert.equal((await get('2001:db8:7::22')).status, 403);
  assert.equal((await admin('auditPage', { event: 'portalDenied' })).count, recorded);
  await settings('stealth');
  const hidden = await get(visitor);
  assert.equal(hidden.status, 404);
  assert.equal(await hidden.text(), '404 page not found\n');
  assert.equal((await get(visitor, '/ui.js')).status, 404);
  const post = await fetch(url + '/portal', { method: 'POST', headers: {
    peer: visitor, 'x-forwarded-proto': 'https',
  } });
  assert.equal(post.status, 404);
  assert.equal(await post.text(), '404 page not found\n');
  assert.equal(route(false, 'POST', '/api/v1/knock', {}, visitor)[0], 403);
  assert.equal((await get(ip, '/missing')).status, 404);
  assert.equal((await get(ip)).status, 200);
  assert.equal((await get(ip, '/', { 'x-forwarded-proto': 'http' })).status, 404);
  await admin('block', { ...denied, id, response: 'standard' });
  assert.equal((await get(visitor)).status, 403);
  await admin('block', { ...denied, id, response: first.id, publicReason: 'Use <VPN> %ip%' });
  const custom = await get(visitor);
  assert.equal(custom.status, 403);
  assert.match(custom.headers.get('content-type'), /text\/html/);
  assert.equal(custom.headers.get('cache-control'), 'no-store');
  const html = await custom.text();
  assert.match(html, /Use &lt;VPN&gt; %ip%/);
  assert.ok(html.includes(visitor) && html.includes('403'));
  assert.ok(!html.includes(denied.name) && !html.includes('<script>'));
  await endpoint('public', visitor)('state', {}, 403);
  await admin('deleteDenial', { id: first.id }, 400);
  await admin('block', { ...denied, id, response: second.id });
  const other = await get(visitor);
  assert.equal(other.status, 404);
  assert.match(await other.text(), /Sorry/);
  await admin('block', { ...denied, name: 'Second match', response: 'stealth', monitor: true });
  const extra = (await data()).blocks[1].id;
  assert.match(await (await get(visitor)).text(), /Sorry/);
  await admin('setEnforcement', { id: extra, monitor: false });
  assert.equal(await (await get(visitor)).text(), '404 page not found\n');
  await admin('removeBlock', { id: extra });
  await admin('removeBlock', { id });
  await settings(first.id);
  await admin('block', denied);
  assert.match(await (await get(visitor)).text(), /Access is restricted for this network/);
  await admin('removeBlock', { id: (await data()).blocks[0].id });
  await admin('deleteDenial', { id: first.id }, 400);
  await admin('countryPolicy', { mode: 'allow', countries: 'CA', unknown: true, response: first.id,
    publicReason: 'Location restricted' });
  const country = await get('2001:db8::1');
  assert.equal(country.status, 403);
  assert.match(await country.text(), /Location restricted · 2001:db8::1 · US/);
  assert.equal((await get(ip)).status, 200);
  await admin('countryPolicy', { mode: 'off', countries: '', response: 'inherit', publicReason: '' });
  await settings('standard');
  await admin('deleteDenial', { id: first.id });
  await admin('deleteDenial', { id: second.id });
  assert.equal((await data()).denials.templates.length, 0);
}

/** Run a single installation through setup, policy changes, enrollment and recovery. */
async function test() {
  // Reject public management clients and cross-origin requests before setup.
  await endpoint('admin', ip)('state', {}, 403);
  await admin('state', {}, 403, { origin: publicOrigin });
  assert.equal((await admin('state')).setup, true);
  const initial = core.read('portal');
  assert.equal(initial.brand.title, 'Knocknock');
  initial.brand.title = 'knocknock';
  core.write('portal', initial);
  assert.equal((await user('state')).brand.title, 'Knocknock');
  initial.brand.title = 'KnockKnock';
  core.write('portal', initial);
  assert.equal((await user('state')).brand.title, 'Knocknock');
  const password = crypto.randomBytes(22).toString('hex');
  const settings = {
    url: publicOrigin,
    days: 90,
    daysMax: 5,
    brand: {
      title: 'Demo',
      message: 'Welcome',
      footer: 'Test',
      accent: '#224477',
      theme: 'light',
      support: 'info@example.com',
    },
  };
  await admin('setup', { ...settings, username: 'test', password, setup: core.read('setup').key });
  await auditTests(password);
  await managementTests();
  assert.equal((await user('state')).brand.title, 'Demo');
  await admin('settings', { ...settings, brand: { ...settings.brand, title: 'knocknock' } });
  assert.equal((await user('state')).brand.title, 'knocknock');
  assert.ok(!fs.existsSync(dir + '/setup.json'));
  await admin('setup', { ...settings, username: 'test', password, setup: 'invalid' }, 403);
  await admin('settings', { ...settings, brand: { ...settings.brand, pageTitle: ' KnockKnock ' } });
  const customBrand = (await user('state')).brand;
  assert.equal(customBrand.pageTitle, 'KnockKnock');
  assert.equal(customBrand.title, 'Demo');
  assert.equal((await admin('state')).data.brand.pageTitle, 'KnockKnock');
  await admin('settings', { ...settings, brand: { ...settings.brand, pageTitle: 'x'.repeat(101) } }, 400);
  // Verify the initial HTML, palettes and browser assets before changing access rules.
  const get = path => fetch(url + path, { headers: { peer: ip, 'x-forwarded-proto': 'https' } });
  const firmware = (file,cookie=cookies.admin,peer=lan)=>fetch(url+'/firmware/'+file,
    {headers:{mode:'admin',peer,cookie,'x-forwarded-proto':'https'}});
  assert.equal((await get('/firmware/installer.mjs')).status,404);
  assert.equal((await firmware('installer.mjs','')).status,401);
  assert.equal((await firmware('installer.mjs',cookies.admin,ip)).status,403);
  assert.equal((await firmware('other.bin')).status,404);
  for (const asset of ['installer.mjs','esptool.mjs']) {
    const module = await firmware(asset);
    assert.equal(module.status,200);
    assert.match(module.headers.get('content-type'),/javascript/);
    assert.ok((await module.text()).includes('ESPLoader'));
  }
  const available = (await admin('state')).data.firmware;
  assert.equal((await user('state')).firmware,undefined);
  const firmwareManifest = await firmware('manifest.json');
  assert.equal(firmwareManifest.status,available ? 200 : 404);
  if (available) {
    const pkg = await firmwareManifest.json();
    assert.equal(pkg.version,available);
    for (const mode of ['factory','update']) {
      const file = await firmware(mode+'.bin');
      assert.equal(file.headers.get('cache-control'),'no-store');
      assert.equal(crypto.createHash('sha256').update(Buffer.from(await file.arrayBuffer())).digest('hex'),pkg[mode].sha256);
    }
  }
  const palette = {soft:'#000000',paper:'#212121',ink:'#ffffff',mute:'#eeeeee',line:'#444444',
    accent:'#abcdef',button:'#111111',chrome:'#112233'};
  const brand = {...settings.brand, pageTitle:'A & <Test>', theme:'auto', palettes:{light:palette,dark:palette}};
  await admin('settings',{...settings,brand});
  assert.deepEqual((await user('state')).brand.palettes,brand.palettes);
  assert.deepEqual((await admin('state')).data.brand.palettes,brand.palettes);
  const loginState = await endpoint('admin',lan,'unsigned')('state');
  assert.equal(loginState.data,null);
  assert.deepEqual(loginState.brand.palettes,brand.palettes);
  assert.equal(loginState.brand.theme,'auto');
  await admin('settings',{...settings,brand:{...brand,palettes:{light:{...palette,ink:'red'}}}},400);
  const home=await get('/');
  assert.match(await home.text(), /<title>A &amp; &lt;Test&gt;<\/title>/);
  assert.match(home.headers.get('x-robots-tag'),/noindex/);
  assert.equal(home.headers.get('x-frame-options'),'DENY');
  assert.match(home.headers.get('permissions-policy'),/camera=/);
  assert.match(await (await get('/robots.txt')).text(), /Allow: \//);
  const manifest=await (await get('/manifest.webmanifest')).json();
  assert.equal(manifest.theme_color,palette.chrome);
  assert.equal(manifest.icons.length,2);
  const icons={};
  for(const [n,path] of [[16,'favicon-16x16'],[32,'favicon-32x32'],[180,'apple-touch-icon'],[192,'icon-192'],[512,'icon-512']]){
    const png=Buffer.from(await (await get('/'+path+'.png')).arrayBuffer());
    assert.equal(png.readUInt32BE(16),n);
    icons[n]=png.toString('base64');
  }
  assert.equal((await get('/favicon.ico')).headers.get('content-type'),'image/x-icon');
  await admin('saveIcons',{icons:{...icons,16:'bad'}},400);
  await admin('saveIcons',{icons});
  assert.deepEqual(core.read('icons'),icons);
  await admin('defaultIcon');
  assert.deepEqual(core.read('icons'),{});
  assert.equal((await (await get('/missing')).json()).error,'Not found.');
  await admin('settings', { ...settings, days: 120 });
  assert.equal((await user('state')).brand.pageTitle, '');
  await endpoint('admin', lan, 'other')('iconCatalog', {}, 401);
  const catalog = await admin('iconCatalog');
  assert.ok(catalog.names.includes('video'));
  for (const [route, type] of Object.entries({
    '/': 'text/html', '/ui.js': 'text/javascript', '/icons.js': 'text/javascript',
    '/style.css': 'text/css', '/fluent-license.txt': 'text/plain',
  })) {
    const asset = await fetch(url + route, { headers: { peer: ip, 'x-forwarded-proto': 'https' } });
    assert.equal(asset.status, 200, route);
    assert.equal(asset.headers.get('content-type').split(';')[0], type);
    assert.ok((await asset.text()).trim(), route);
  }
  const glyph = await fetch(url + '/fluent/video.svg', {
    headers: { peer: ip, 'x-forwarded-proto': 'https' },
  });
  assert.equal(glyph.status, 200);
  assert.match(await glyph.text(), /<svg/);
  await admin(
    'app',
    {
      slug: 'broken',
      name: 'Invalid',
      url: 'https://invalid.example.com',
      icon: 'fluent:../bad',
      description: '',
      order: 1,
    },
    400,
  );
  await admin('app', {
    slug: 'media',
    name: 'Media',
    icon: 'fluent:video',
    url: 'https://media.example.com',
    enabled: true,
    order: 1,
    description: '',
  });
  const profile = {
    name: 'Account',
    email: 'person@example.com',
    days: 30,
    hours: 24,
    policy: 'pin',
    apps: ['media'],
    enabled: true,
  };
  await admin('user', profile);
  const data = (await admin('state')).data;
  assert.equal(data.days, 120);
  assert.equal(data.build.version, require('../src/updates').installed.version);
  await endpoint('admin', lan, 'signed-out')('checkUpdates', {}, 401);
  const updates = require('../src/updates');
  const original = updates.check;
  try {
    updates.check = async (force) => ({ status: force ? 'manual' : 'automatic' });
    assert.equal((await admin('checkUpdates', { force: true })).status, 'manual');
    assert.equal((await admin('checkUpdates')).status, 'automatic');
  } finally {
    updates.check = original;
  }
  // An unfamiliar address may request review. Even approval alone grants no access.
  const id = data.users[0].id;
  await admin('requestGate',{enabled:true,prompt:'Shared word?',answer:'Blue'});
  assert.equal((await user('state')).prompt,'Shared word?');
  await user('request',{email:'new@example.org',answer:'wrong'},400);
  const {ref}=await user('request',{email:'new@example.org',answer:'blue'});
  assert.match(ref,/^[A-F0-9]{4}-[A-F0-9]{4}-[A-F0-9]{4}$/);
  await user('request',{email:'spam@example.org',website:'spam',answer:'blue'});
  assert.equal((await user('request',{email:'NEW@example.org',answer:'blue'})).ref,ref);
  const otherRef=(await endpoint('public',mobile)('request',{email:'new@example.org',answer:'blue'})).ref;
  assert.notEqual(otherRef,ref);
  assert.equal((await admin('state')).data.requests.length,1);
  assert.equal((await admin('state')).data.requests[0].email,'new@example.org');
  assert.equal(verify(ip),403);
  // Creation, invitation and request removal must succeed or fail together.
  const fresh = await roam('request',{email:'Alex@example.org',device:'Laptop',answer:'blue'});
  const create = {...profile, name:'Alex', ref:fresh.ref, email:'ignored@example.org'};
  await admin('approveNew',create,400);
  create.verified = true;
  await admin('approveNew',{...create,apps:[]},400);
  await admin('approveNew',{...create,id},400);
  await admin('approveNew',{...create,name:profile.name},400);
  const unchanged = (await admin('state')).data;
  assert.equal(unchanged.users.length,1);
  assert.equal(unchanged.requests.length,2);
  const link = (await admin('approveNew',create)).invitation;
  const created = (await admin('state')).data.users.find(u => u.name === 'Alex');
  assert.equal(created.email,'alex@example.org');
  assert.equal(created.enabled,true);
  assert.deepEqual(created.apps,profile.apps);
  assert.equal(verify(mobile),403);
  assert.equal((await roam('state')).deviceHint,undefined);
  const hint = {invite:link.split('#invite=')[1]};
  assert.equal((await roam('state',hint)).deviceHint,'Laptop');
  await admin('approveNew',{...create,name:'Other'},400);
  // Exercise DNS, linked key grants, and revocation through the real admin API.
  const dns = require('../src/domains');
  assert.equal(dns.safe('192.168.1.30',false),false);
  assert.equal(dns.safe('192.168.1.30',true),true);
  assert.equal(dns.safe('fd00::1',true),true);
  for (const bad of ['127.0.0.1','::1','::ffff:127.0.0.1','169.254.169.254','fe80::1','203.0.113.2'])
    assert.equal(dns.safe(bad,true),false);
  const now = Date.now();
  const cached = {family:'A',records:{},host:'test.example.org'};
  const multi = {resolve4:async()=>[{address:'8.8.8.8',ttl:2},{address:'1.1.1.1',ttl:7200}]};
  const timeout = {resolve4:async()=>{throw Object.assign(Error(),{code:'ETIMEOUT'});}};
  const lookup = (resolver,at,opts={}) => dns.resolve(cached,{...dns.defaults,...opts},resolver,()=>at);
  assert.equal((await lookup(multi,now,{limit:1})).records.A.ips.length,0);
  Object.assign(cached,await lookup(multi,now));
  assert.equal(cached.next,now+300000);
  assert.deepEqual((await lookup({resolve4:async()=>[]},now)).records.A.ips,[]);
  Object.assign(cached,await lookup(timeout,cached.next));
  assert.equal(cached.records.A.ips.length,2);
  assert.equal((await lookup(timeout,now+25*3600000)).records.A.ips.length,0);
  assert.equal(dns.active({}, {enabled:true,apps:['media'],expires:now},now),false);
  assert.equal(dns.active({}, {enabled:true,apps:['media'],expires:null},now),true);
  const linkedUser = {users:[{enabled:true,id:'owner',apps:['media','books']}]};
  const permission = dns.permission(linkedUser,{uid:'owner',apps:['books']});
  assert.deepEqual(dns.scopes(linkedUser,permission),['books']);
  linkedUser.users[0].apps=['media'];
  assert.deepEqual(dns.scopes(linkedUser,permission),[]);
  assert.deepEqual(dns.scopes(linkedUser,{...permission,inherit:true}),['media']);
  await assert.rejects(dns.secureLookup('test.example.org','A',async uri=>{
    assert.equal(uri.protocol,'https:');
    return {ok:false};
  }),/Encrypted DNS failed/);
  const host = 'home.example.org', address = '8.8.8.8';
  const domain = {name:'Home',host,mode:'standard',family:'both',enabled:true,uid:created.id,inherit:true};
  const priorFetch = global.fetch;
  let answers = [address,'8.8.4.4','127.0.0.1'];
  global.fetch = async (uri, opts) => {
    if (!(uri instanceof URL)) return priorFetch(uri,opts);
    assert.equal(uri.protocol,'https:');
    if (uri.hostname==='cloudflare-dns.com') return {ok:false};
    assert.equal(uri.hostname,'dns.google');
    const v6 = uri.searchParams.get('type')==='AAAA';
    return Response.json({Status:0,Answer:(v6?['2606:4700:4700::1111']:answers).map(data=>
      ({name:host+'.',data,type:v6?28:1,TTL:10}))});
  };
  try {
    await admin('domain',{...domain,host:'https://bad.invalid'},400);
    await admin('domain',{...domain,inherit:false,apps:['other']},400);
    await admin('dnsSettings',{...dns.defaults,servers:''});
    const {domainId} = await admin('domain',domain);
    const saved = (await admin('state')).data.domains[0];
    assert.equal(saved.addresses.length,3);
    const allows = async () => (await admin('state')).data.activeAllows;
    const ipv6 = '2606:4700:4700::1111';
    const dnsGrant = (await allows()).find(x => x.kind === 'DNS' && x.ip === ipv6);
    assert.equal(dnsGrant.owner, 'Alex');
    assert.equal(verify(ipv6), 204);
    const previous = process.env.PERMANENT_IPS;
    try {
      process.env.PERMANENT_IPS = '2606:4700:4700::/48';
      assert.equal((await allows()).find(x => x.ref === dnsGrant.ref).permanent, true);
      await admin('revokeAllow', { id: dnsGrant.ref }, 403);
    } finally {
      if (previous === undefined) delete process.env.PERMANENT_IPS;
      else process.env.PERMANENT_IPS = previous;
    }
    await endpoint('admin', lan, 'signed-out')('revokeAllow', { id: dnsGrant.ref }, 401);
    await admin('revokeAllow', { id: dnsGrant.ref });
    assert.equal(verify(ipv6), 403);
    assert.equal(verify(address), 204);
    await admin('resolveDomain', { id: domainId });
    assert.equal(verify(ipv6), 204);
    const snapshot = portal.store();
    const report = await admin('diagnose',{domainId,app:'*'});
    assert.deepEqual(report.addresses.map(a=>a.ip).sort(),saved.addresses.slice().sort());
    assert.ok(report.addresses.every(a=>a.allowed===1));
    assert.deepEqual(portal.store(),snapshot);
    await admin('diagnose',{domainId:'missing',app:'*'},400);
    await admin('diagnose',{domainId,ip,app:'*'},400);
    await endpoint('admin',lan,'signed-out')('diagnose',{domainId,app:'*'},401);
    assert.ok(saved.expires > Date.now()+89*86400000);
    assert.equal(verify(address),204);
    assert.equal(verify('2606:4700:4700::1111'),204);
    assert.equal(verify(address,'other'),403);
    assert.equal(verify('127.0.0.1'),403);
    const diag = await admin('diagnose',{ip:address,app:'media'});
    assert.equal(diag.domains[0].owner,'Alex');
    assert.equal(diag.allowed,true);
    await admin('block',{name:'deny',scope:'',entries:address});
    const mixed = await admin('diagnose',{domainId,app:'media'});
    assert.equal(mixed.addresses.find(a=>a.ip===address).allowed,0);
    assert.ok(mixed.addresses.filter(a=>a.ip!==address).every(a=>a.allowed===1 && a.total===1));
    assert.equal(verify(address),403);
    await admin('domain',{...domain,id:domainId,mode:'trusted',never:true});
    assert.equal(verify(address),204);
    const blockId = (await admin('state')).data.blocks[0].id;
    await admin('setOverride',{id:blockId,override:true});
    assert.equal(verify(address),403);
    await admin('removeBlock',{id:blockId});
    await admin('domain',{...domain,id:domainId,mode:'monitor'});
    assert.ok(!(await allows()).some(x => x.kind === 'DNS' && x.source === domainId));
    assert.equal(verify(address),403);
    await admin('domain',{...domain,id:domainId});
    answers = ['1.1.1.1'];
    await admin('resolveDomain',{id:domainId});
    assert.equal(verify(address),403);
    assert.equal(verify('1.1.1.1'),204);
    assert.ok((await admin('dnsHistory',{id:domainId})).history[0].before.includes(address));
    // Only a signed-in administrator may render an encrypted provisioning envelope.
    const packet = { payload: 'A'.repeat(400) };
    await endpoint('admin', lan, 'unpaired')('deviceQr', packet, 401);
    await user('deviceQr', packet, 403);
    await admin('deviceQr', { payload: 'http://wrong.example/' }, 400);
    await admin('deviceQr', { payload: 'A'.repeat(8001) }, 400);
    const qr = await admin('deviceQr', packet);
    assert.match(qr.images[0], /^data:image\/png;base64,/);
    assert.equal((await admin('deviceQr', { payload: 'A'.repeat(1400) })).images.length, 2);
    const linked = await admin('key',{name:'linked',uid:created.id,inherit:true});
    assert.match(linked.token, /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(await admin('state')).includes(linked.token));
    const renew = () => route(false,'POST','/api/v1/knock',{authorization:'Bearer '+linked.token},address);
    assert.deepEqual(renew()[1].applications,['media']);
    const renewal = latest();
    assert.equal(renewal.event, 'apiRenew');
    assert.equal(renewal.ip, address);
    assert.equal(renewal.who, 'linked');
    assert.ok(!JSON.stringify(renewal).includes(linked.token));
    const count = async () => (await admin('auditPage',{event:'apiRenew'})).count;
    const initialCount = await count();
    renew();
    assert.equal(await count(), initialCount);
    const policy = (await admin('state')).data.auditSettings;
    await admin('auditSettings', { ...policy, debugRenewals:true });
    renew();
    assert.equal(latest().method, 'Routine renewal');
    await admin('auditSettings', policy);
    const checkIn = (suffix = "", wifiStatus, settings) => route(false,'POST','/api/v1/knock',{
      authorization:'Bearer '+linked.token,
      'x-knock-wifi-status':wifiStatus, 'x-knock-settings':settings,
      'x-knock-device':'c3-v1;0.3.1;612;-64;1;auto;cloudflare;plain;0123456789abcdef' + suffix,
    }, address);
    assert.equal(checkIn()[0], 200);
    const device = async () => (await admin('state')).data.keys.find(k=>k.name==='linked').companion;
    assert.equal((await device()).signal, -64);
    assert.equal((await device()).boot, undefined);
    await user('deviceCommand', {id:'linked', command:'restart'}, 403);
    await admin('deviceCommand', {id:'linked', command:'shell'}, 400);
    await admin('deviceCommand', {id:'linked', command:'interval-4'}, 400);
    assert.equal(checkIn(';0')[1].wakeSeconds, 300);
    const changeDns = command => ({id:'linked', command});
    const custom = 'dns:custom:192.0.2.1::cloudflare';
    await admin('deviceCommand', changeDns(custom), 400);
    checkIn(';4;ready');
    await user('deviceCommand', changeDns(custom), 403);
    for (const bad of ['dns:google:::google','dns:custom:999.1.2.3::off','dns:auto:::off\\n','dns:auto:192.0.2.1::off'])
      await admin('deviceCommand', changeDns(bad), 400);
    await admin('deviceCommand', changeDns(custom));
    assert.equal(checkIn(';4;ready')[1].command, custom);
    assert.equal(checkIn(';4;rollback')[1].command, undefined);
    checkIn(';4;ready');
    assert.equal((await device()).dnsOutcome, 'rollback');
    await admin('deviceCommand', changeDns('dns:google:::off'));
    assert.equal(checkIn(';4;ready')[1].command, 'dns:google:::off');
    assert.equal(checkIn(';4;trial')[1].command, undefined);
    assert.equal((await device()).dnsOutcome, 'trial');
    checkIn(';4;saved');
    assert.equal((await device()).dnsOutcome, 'saved');
    const wifi = {id:'linked',command:'wifi-add',payload:Buffer.alloc(70,42).toString('base64')};
    await admin('deviceCommand', wifi, 400);
    checkIn(';4;ready;4;ready');
    await admin('deviceCommand', wifi, 400);
    checkIn(';4;ready;2;ready');
    await user('deviceCommand', wifi, 403);
    await admin('deviceCommand', {...wifi,payload:'plain text'}, 400);
    await admin('deviceCommand', wifi);
    assert.ok(!JSON.stringify(await admin('state')).includes(wifi.payload));
    await admin('deviceCommand', {id:'linked',command:'cancel'});
    assert.equal(checkIn(';4;ready;2;ready')[1].wifiPayload, undefined);
    await admin('deviceCommand', wifi);
    assert.equal(checkIn(';4;ready')[1].wifiPayload, undefined);
    const delivered = checkIn(';4;ready;2;ready')[1];
    assert.equal(delivered.command, 'wifi-add');
    assert.equal(delivered.wifiPayload, wifi.payload);
    assert.ok(!JSON.stringify(latest()).includes(wifi.payload));
    assert.equal(checkIn(';4;ready;3;added')[1].wifiPayload, undefined);
    checkIn(';4;ready;3;ready');
    assert.equal((await device()).wifiOutcome, 'added');
    assert.equal((await device()).profiles, 3);
    checkIn(';1;ready', '2;ready');
    assert.equal((await device()).profiles, 2);
    await admin('deviceCommand', {id:'linked', command:'interval-0'});
    assert.equal(checkIn(';1;ready', '2;ready')[1].command, 'interval-0');
    const waiting = await device();
    assert.equal(waiting.hours, 1);
    assert.equal(waiting.seenAt, waiting.command.sentAt);
    assert.equal(checkIn(';0;ready', '2;ready')[1].command, undefined);
    const confirmed = await device();
    assert.equal(confirmed.hours, 0);
    assert.ok(confirmed.seenAt > confirmed.command.sentAt);
    assert.equal(confirmed.nextAt - confirmed.seenAt, 300000);
    const preview = Buffer.alloc(128,3).toString('base64');
    const edit = {id:'linked', name:'living-room',deviceName:'Living room',uid:created.id,
      inherit:true, payload:Buffer.alloc(160,5).toString('base64')};
    await admin('editDevice',edit,400); // no preview on older boards
    checkIn(';0;ready','2;ready','ready;'+preview);
    await user('editDevice',edit,403);
    await admin('editDevice',{...edit,name:'bad name'},400);
    await admin('editDevice',{...edit,payload:'plaintext'},400);
    await admin('editDevice',edit);
    assert.equal(verify(address),204);
    const renamed = (await admin('state')).data.keys.find(k=>k.name===edit.name);
    assert.equal(renamed.deviceName,'Living room');
    assert.equal(renamed.companion.preview,preview);
    assert.ok(!JSON.stringify(renamed).includes(edit.payload));
    await admin('editDevice',{...edit,id:edit.name},400);
    const trial = route(false,'POST','/api/v1/knock',{authorization:'Bearer '+linked.token,
      'x-knock-settings':'trial'},'203.0.113.22');
    assert.deepEqual(trial,[200,{verified:true}]);
    assert.equal(verify(address),204);
    const delivery = checkIn(';0;ready','2;ready','ready;'+preview)[1];
    assert.equal(delivery.command,'settings');
    assert.equal(delivery.settingsPayload,edit.payload);
    assert.ok(!JSON.stringify(latest()).includes(edit.payload));
    assert.equal(checkIn(';4;ready','2;ready','saved;'+preview)[1].command,undefined);
    await admin('editKey',{id:edit.name,name:'linked',uid:created.id,inherit:true});
    assert.equal((await device()).editOutcome,'saved');
    assert.equal(verify(address),204);
    await admin('editDevice',{...edit,name:'linked',inherit:false,apps:['media']});
    assert.equal(verify(address),403);
    assert.equal((await device()).command.action,'settings');
    await admin('deviceCommand',{id:'linked',command:'cancel'});
    assert.equal(checkIn(';4;ready','2;ready','ready;'+preview)[1].command,undefined);
    await admin('editDevice',{...edit,name:'linked'});
    assert.equal(verify(address),403);
    assert.equal(checkIn(';4;ready','2;ready','ready;'+preview)[1].command,'settings');
    checkIn(';4;ready','2;ready','rollback;'+preview);
    assert.equal((await device()).editOutcome,'rollback');
    await admin('deviceCommand', {id:'linked', command:'interval-2'}, 400);
    for (const hours of [1,4,6,12,24,0]) {
      await admin('deviceCommand', {id:'linked', command:'interval-' + hours});
      const result = checkIn(';0')[1];
      assert.equal(result.command, 'interval-' + hours);
      const seen = await device();
      assert.equal(result.wakeSeconds, hours ? Math.min(hours*3600, (Date.parse(result.expires)-seen.seenAt)/1000-1200) : 300);
      assert.equal(seen.nextAt, seen.seenAt + result.wakeSeconds * 1000);
      assert.equal(checkIn(';' + hours)[1].command, undefined);
      assert.equal((await device()).hours, hours);
      await admin('deviceCommand', {id:'linked', command:'identify'});
      assert.ok((await device()).command.until > (await device()).nextAt);
      await admin('deviceCommand', {id:'linked', command:'cancel'});
    }
    await admin('deviceCommand', {id:'linked', command:'restart'});
    await admin('deviceCommand', {id:'linked', command:'cancel'});
    assert.equal(checkIn()[1].command, undefined);
    await admin('deviceCommand', {id:'linked', command:'identify'});
    assert.equal(checkIn()[1].command, 'identify');
    assert.ok((await device()).command.sentAt);
    assert.equal(checkIn()[1].command, undefined);
    await admin('deviceCommand', {id:'linked', command:'restart'});
    assert.equal(verify(address),204);
    const apiGrant = (await allows()).find(x => x.kind === 'API key' && x.name === 'linked');
    assert.equal(apiGrant.owner, 'Alex');
    await admin('revokeAllow', { id: apiGrant.ref });
    const revoked = latest();
    assert.equal(revoked.ip, lan);
    assert.equal(revoked.grantIp, address);
    assert.equal(revoked.actor, 'test');
    assert.equal(verify(address), 403);
    assert.equal(verify('1.1.1.1'), 204);
    assert.equal(checkIn()[1].command, undefined);
    await admin('revokeAllow', { id: apiGrant.ref }, 409);
    assert.equal(verify(address), 204);
    await admin('editKey',{id:'linked',uid:created.id,apps:['media']});
    assert.equal(verify(address),403);
    assert.equal(renew()[0],200);
    await admin('user',{...profile,name:'Alex',id:created.id,enabled:false});
    assert.equal(verify(address),403);
    assert.equal(verify('1.1.1.1'),403);
    assert.equal(renew()[0],401);
    await admin('deleteUser',{id:created.id});
    assert.equal(verify(address),403);
    assert.equal(verify('1.1.1.1'),403);
    await admin('removeDomain',{id:domainId});
    await admin('diagnose',{domainId,app:'*'},400);
    await admin('revoke',{name:'linked'});
  } finally { global.fetch = priorFetch; }
  assert.equal((await roam('state',hint)).deviceHint,undefined);
  await admin('approve',{id,ref},400);
  const invitation = (await admin('approve',{id,ref,verified:true,device:'Office PC'})).invitation;
  assert.equal((await admin('state')).data.requests.length,0);
  await admin('approve',{id,ref,verified:true},400);
  assert.equal(verify(ip),403);
  // Compare policy diagnostics with ForwardAuth for both address families.
  const block={name:'Test',scope:'',entries:'198.51.100.0/24\n# mobile\n2001:db8::/32'};
  await admin('block',{...block,entries:'bad'},400);
  await admin('block',block);
  const getBlock=async()=> (await admin('state')).data.blocks[0].id;
  await user('state',{},403);
  const oldConfig=core.read('config');
  core.write('config',{...oldConfig,permanent_ips:[ip,'2001:db8::1']});
  assert.equal(verify(ip),204);
  assert.equal((await admin('diagnose',{ip,app:'media'})).allowed,true);
  const exempt = await admin('diagnose',{ip,app:'media'});
  assert.equal(exempt.reasons[0].blocks,false);
  assert.equal(exempt.reasons[0].result,'Permanent allow wins');
  assert.equal(verify('2001:db8::1'),204);
  await admin('removeBlock',{id:await getBlock()});
  await admin('block',{...block,override:true,scope:'app:media'});
  assert.equal(verify(ip),403);
  assert.equal(verify(ip,'other'),204);
  assert.equal((await admin('diagnose',{ip,app:'media'})).allowed,false);
  const enforced = await admin('diagnose',{ip,app:'media'});
  assert.equal(enforced.reasons[0].blocks,true);
  assert.match(enforced.reasons[0].detail,/198\.51\.100\.0\/24/);
  const ruleID=await getBlock();
  await admin('setEnforcement',{id:ruleID},400);
  await admin('setEnforcement',{id:ruleID,monitor:true});
  await admin('setEnforcement',{id:ruleID,monitor:true});
  assert.equal(verify(ip),204);
  const edit={...block,id:ruleID,name:'Edited',entries:ip,override:true};
  assert.equal((await admin('diagnose',{ip,app:'media'})).reasons[0].result,'Monitor only');
  await admin('block',{...edit,hours:1});
  const expiry=(await admin('state')).data.blocks[0].until;
  assert.ok(expiry>Date.now());
  assert.equal(verify(ip),403);
  // Inline changes must preserve the other switch, scope, entries and expiry.
  const ruleState = async () => (await admin('state')).data.blocks[0];
  const originalRule = await ruleState();
  await admin('setOverride',{id:ruleID,override:'false'},400);
  await admin('setOverride',{id:'missing',override:true},400);
  await admin('setOverride',{id:ruleID,override:false});
  assert.deepEqual(await ruleState(), {...originalRule,override:false});
  assert.equal(verify(ip),204);
  await admin('setEnforcement',{id:ruleID,monitor:true});
  await admin('setOverride',{id:ruleID,override:true});
  assert.deepEqual(await ruleState(), {...originalRule,monitor:true});
  assert.equal(verify(ip),204);
  await admin('setEnforcement',{id:ruleID,monitor:false});
  assert.deepEqual(await ruleState(), originalRule);
  assert.equal(verify(ip),403);
  await admin('block',{...edit,entries:mobile});
  const edited=(await admin('state')).data.blocks;
  assert.equal(edited.length,1);
  assert.equal(edited[0].id,ruleID);
  assert.equal(edited[0].until,expiry);
  await admin('block',{...edit,entries:'invalid'},400);
  await admin('block',{...edit,id:'missing'},400);
  assert.equal(verify(ip),204);
  await admin('removeBlock',{id:await getBlock()});
  core.write('config',oldConfig);
  // A failed country import must leave the previous lookup table usable.
  await admin('countryPolicy',{mode:'allow',countries:'CA'},400);
  // Synthetic Country CSV ZIP with 198.51.100.0/24 (CA) and 2001:db8::/32 (US).
  const archive=Buffer.from('UEsDBBQAAAAIAOFFll0FbncaWAAAAIMAAAAmAAAAdGVzdC9HZW9MaXRlMi1Db3VudHJ5LUxvY2F0aW9ucy1lbi5jc3ZLT83PS8xNjc9M0cnJT07MSY1Pzk9J1UnOzyvJzEvNK0HnghQDuaV5JUWV8ZnF+TB5iABIlstQJzVPx89RxzE3tSgzOVHH2VHHOTEvMSWRywhNJjQYiBwBUEsDBBQAAAAIAOFFll0HTeCkPgAAAEQAAAAlAAAAdGVzdC9HZW9MaXRlMi1Db3VudHJ5LUJsb2Nrcy1JUHY0LmNzdstLLSnPL8rWSU/Nz0vMTY3PTNEpSk3PLC5JLUpNiU/OL80rKaqMR8hyGVpa6Jka6hkaGOgZ6BuZ6BjqGAIAUEsDBBQAAAAIAOFFll26IpnBOgAAAEIAAAAlAAAAdGVzdC9HZW9MaXRlMi1Db3VudHJ5LUJsb2Nrcy1JUHY2LmNzdstLLSnPL8rWSU/Nz0vMTY3PTNEpSk3PLC5JLUpNiU/OL80rKaqMR8hyGRkYGFqlJFlYWekbG+kAIQBQSwECFAAUAAAACADhRZZdBW53GlgAAACDAAAAJgAAAAAAAAAAAAAAgAEAAAAAdGVzdC9HZW9MaXRlMi1Db3VudHJ5LUxvY2F0aW9ucy1lbi5jc3ZQSwECFAAUAAAACADhRZZdB03gpD4AAABEAAAAJQAAAAAAAAAAAAAAgAGcAAAAdGVzdC9HZW9MaXRlMi1Db3VudHJ5LUJsb2Nrcy1JUHY0LmNzdlBLAQIUABQAAAAIAOFFll26IpnBOgAAAEIAAAAlAAAAAAAAAAAAAACAAR0BAAB0ZXN0L0dlb0xpdGUyLUNvdW50cnktQmxvY2tzLUlQdjYuY3N2UEsFBgAAAAADAAMA+gAAAJoBAAAAAA==','base64');
  const geo=require('../src/geo');
  const upload=async(cookie,body)=>fetch(url+'/country',{method:'POST',body,headers:{
    mode:'admin',peer:lan,origin:process.env.ADMIN_ORIGIN,cookie,
    'x-forwarded-proto':'https','x-knock-ui':'1'}});
  assert.equal((await upload('',archive)).status,401);
  assert.equal((await upload(cookies.admin,archive)).status,200);
  assert.equal((await upload(cookies.admin,Buffer.from('broken'))).status,400);
  assert.equal(geo.country(ip),'CA');
  assert.equal(geo.country('2001:db8::abcd'),'US');
  assert.equal(geo.country(mobile),null);
  await admin('countryPolicy',{mode:'allow',countries:'CA',unknown:true});
  const checkIP=async ip=>(await admin('diagnose',{ip,app:'media'})).blocked;
  assert.equal(await checkIP(ip),false);
  assert.equal(await checkIP('2001:db8::abcd'),true);
  assert.equal(await checkIP(mobile),true);
  await admin('block',block);
  const combined = await admin('diagnose',{ip:'2001:db8::abcd',app:'media'});
  assert.deepEqual(combined.reasons.map(r=>[r.kind,r.blocks]),[['ip',true],['country',true]]);
  assert.match(combined.reasons[0].detail,/2001:db8::\/32/);
  assert.match(combined.reasons[1].detail,/US is outside/);
  await admin('removeBlock',{id:await getBlock()});
  await admin('countryPolicy',{mode:'off',countries:''});
  await denialTests();
  await admin('geoConfig',{account:'282',secret:'dummy-test-key',automatic:true});
  const originalFetch=global.fetch;
  try{
    global.fetch=async (uri,params)=>{
      assert.ok(uri.startsWith('https://download.maxmind.com/'));
      assert.ok(params.headers.Authorization.startsWith('Basic '));
      return new Response(archive);
    };
    await geo.update();
    assert.equal(geo.status().error,false);
  } finally {global.fetch=originalFetch;}
  assert.ok(!JSON.stringify(await admin('state')).includes('dummy-test-key'));

  const pending = (await admin('state')).data.invites[0];
  assert.ok(pending.recoverable);
  assert.equal(pending.digest, undefined);
  portal.init();
  assert.equal((await admin('copyInvite', { id: pending.id })).invitation, invitation);
  assert.equal((await admin('state')).data.invites[0].until, pending.until);
  await endpoint('admin', lan, 'other')('copyInvite', { id: pending.id }, 401);
  await endpoint('admin', lan, 'other')('pause', {}, 401);
  const before = portal.store();
  const preview = await admin('preview', { id });
  assert.deepEqual(
    preview.account.apps.map((a) => a.slug),
    ['media'],
  );
  assert.equal(verify(lan), 403);
  assert.deepEqual(portal.store(), before);
  const invite = invitation.split('#invite=')[1];
  assert.equal((await user('state',{invite})).deviceHint,'Office PC');
  await user('enroll', { invite, pin: '12345' }, 400);
  await user('enroll', { invite, pin: '125764' });
  const enrolled = latest();
  assert.equal(enrolled.method, 'New browser · Invitation + PIN');
  assert.equal(enrolled.device, 'Browser');
  assert.ok(!JSON.stringify(enrolled).includes(invite));
  await user('enroll', { invite, pin: '125764' }, 403);
  const passkey = await passkeyTests();
  await admin('copyInvite', { id: pending.id }, 410);
  assert.deepEqual((await user('state')).account.apps, preview.account.apps);
  assert.equal(verify(ip), 204);
  assert.equal(verify(ip, 'other'), 403);
  // The all-app report should distinguish grants from the final policy decision.
  const any = address => admin('diagnose', {ip:address,app:'*'});
  await endpoint('admin',lan,'signed-out')('diagnose',{ip,app:'*'},401);
  await admin('app',{slug:'other',name:'Other',url:'https://other.example.com',enabled:true,
    order:2,description:'',icon:''});
  assert.deepEqual((await admin('state')).data.diagnosticApps.map(a=>a.slug),['media','other']);
  const all = (await any(ip)).results;
  assert.deepEqual(all.map(a=>[a.slug,a.allowed,a.users]),[['media',true,['Account']],['other',false,[]]]);
  assert.ok(!JSON.stringify(all).includes(profile.email));
  await admin('block',{name:'Scoped deny',scope:'app:media',entries:ip});
  assert.equal((await any(ip)).results[0].allowed,false);
  await admin('removeBlock',{id:await getBlock()});
  assert.equal((await roam('state')).account.apps.length, 0);
  await roam('knock', { pin: '000000' }, 403);
  await roam('knock', { pin: '125764' });
  const knock = latest();
  assert.equal(knock.method, 'Remembered browser + PIN');
  assert.equal(knock.previousIp, ip);
  assert.equal(knock.grantIp, mobile);
  assert.ok(knock.until > Date.now());
  assert.equal(verify(ip), 403);
  assert.equal(verify(mobile), 204);
  assert.equal(route(false, 'POST', '/api/v1/knock', { authorization: 'Bearer ' + bearer }, ip)[0], 200);
  assert.equal(verify(ip), 204);
  assert.equal(verify(mobile), 204);
  const apiReport = (await any(ip)).results[0];
  assert.deepEqual(apiReport.keys,['agent']);
  assert.deepEqual(apiReport.users,[]);
  assert.deepEqual((await any(mobile)).results[0].users,['Account']);
  process.env.PERMANENT_IPS = '192.168.7.0/24';
  assert.ok((await any(lan)).results.every(a=>a.allowed && a.permanent && !a.users.length));
  assert.equal(verify(lan), 204);
  await admin('pause');
  // Pause applies even to permanent allows and independent automation grants.
  assert.ok((await any(lan)).results.every(a=>!a.allowed));
  portal.init();
  assert.equal((await admin('state')).data.paused, true);
  assert.equal((await roam('state')).account, null);
  for (const addr of [ip, mobile, lan]) assert.equal(verify(addr), 403);
  assert.equal(route(false, 'POST', '/api/v1/knock', { authorization: 'Bearer ' + bearer }, ip)[0], 403);
  await roam('knock', { pin: '125764' }, 403);
  await user('enroll', { invite, pin: '125764' }, 403);
  await admin('resume');
  for (const addr of [ip, mobile, lan]) assert.equal(verify(addr), 204);
  delete process.env.PERMANENT_IPS;
  assert.ok(!JSON.stringify(await admin('state')).includes('125764'));
  assert.ok(!JSON.stringify(await user('state')).includes(profile.email));
  await user('settings', settings, 403, { origin: 'https://wrong.example.com' });
  await admin('device', { id: (await admin('state')).data.devices[0].id });
  const { challenge } = await roam('signInOptions');
  await roam('signInPasskey', { challenge, credential: passkey(challenge, false, 2) }, 403);
  assert.equal(verify(mobile), 403);
  assert.equal(verify(ip), 204);
  await admin('user', { ...profile, id, pin: '000027', policy: 'tap' });
  const second = (await admin('invite', { id })).invitation.split('#invite=')[1];
  await roam('enroll', { invite: second, pin: '100000' }, 403);
  await roam('enroll', { invite: second, pin: '000027' });
  assert.equal((await roam('state')).prompt, '');
  await roam('disconnect');
  assert.equal((await roam('state')).prompt, '');
  const stopped = (await roam('state')).account;
  assert.equal(stopped.expires, null);
  assert.deepEqual(stopped.apps, []);
  assert.equal(verify(mobile), 403);
  await roam('knock');
  assert.equal(latest().method, 'Remembered browser · One tap');
  assert.equal(verify(mobile), 204);
  const browser = (await admin('state')).data.activeAllows.find(x => x.kind === 'Browser' && x.ip === mobile);
  await admin('revokeAllow', { id: browser.ref });
  assert.equal(verify(mobile), 403);
  assert.equal((await roam('state')).account.expires, null);
  await roam('knock');
  assert.equal(verify(mobile), 204);
  // A user can remove recovery alone. Admin revocation retires the entire slot.
  const tapSign = authenticator(publicOrigin);
  async function addTapKey() {
    const options = await roam('registerOptions', { pin: '000027' });
    await roam('registerPasskey', {
      challenge: options.challenge, credential: tapSign(options.challenge, options.user.id),
    });
  }
  await addTapKey();
  await roam('removePasskey', { pin: '000027' });
  assert.equal((await roam('state')).account.hasPasskey, false);
  assert.equal(verify(mobile), 204);
  await addTapKey();
  const pendingSignIn = await roam('signInOptions');
  await admin('revokePasskey', { id: (await admin('state')).data.passkeys[0].id });
  await roam('signInPasskey', {
    challenge: pendingSignIn.challenge, credential: tapSign(pendingSignIn.challenge),
  }, 403);
  assert.equal(verify(mobile), 403);
  const third = (await admin('invite', { id })).invitation.split('#invite=')[1];
  await roam('enroll', { invite: third, pin: '000027' });
  await roam('forget');
  assert.equal((await roam('state')).prompt, 'Shared word?');
  assert.equal(verify(mobile), 403);
  // Simulate an upgrade without a stored revision. Issuing a key must not
  // change the portal file, and saving a new password must retire that key.
  const legacy = portal.store();
  assert.match(legacy.admin.credentialRevision, /^[0-9a-f]{64}$/);
  delete legacy.admin.credentialRevision;
  core.write('portal', legacy);
  const pendingKey = portal.issueRecovery();
  assert.deepEqual(portal.store(), legacy);
  const replacement = crypto.randomBytes(22).toString('hex');
  await admin('credentials', {current:password, username:'test', password:replacement});
  assert.match(portal.store().admin.credentialRevision, /^[0-9a-f]{64}$/);
  await admin('recoverAdmin', {recoveryKey:pendingKey, password, confirmPassword:password}, 403);
  await admin('credentials', {current:replacement, username:'test', password});
  const qr = await admin('mfaStart', { current: password });
  assert.match(qr.qr, /^data:image\/png/);
  await admin('logout');
  await admin('settings', settings, 401);
  await admin('login', { username: 'test', password });
  // Exercise the login verifier independently of QR decoding.
  const s = portal.store(),
    otp = new OTP.TOTP({ secret: new OTP.Secret({ size: 20 }) });
  s.admin.secret = otp.secret.base32;
  core.write('portal', s);
  await admin('logout');
  await admin('login', { username: 'test', password }, 400);
  const code = otp.generate();
  await admin('login', { username: 'test', password, code });
  await admin('logout');
  await admin('login', { username: 'test', password, code }, 401);
  await recoveryTests(password, otp);
  console.log('Portal checks passed');
}
// #endregion

// #region Administrator recovery
// Use a real child process so the test catches differences in CLI storage paths.
/** Run the real CLI against the temporary volume and check both recovery paths. */
async function recoveryTests(original, otp) {
  const issue = (...args) => require('node:child_process').execFileSync(
    process.execPath, [require.resolve('../src/app'), 'reset-admin', ...args],
    { encoding: 'utf8', stdio: ['ignore','pipe','pipe'] },
  ).trim();
  const next = crypto.randomBytes(22).toString('hex');
  const params = recoveryKey => ({recoveryKey, password: next, confirmPassword: next});
  // A legacy admin can also redeem a new key without changing credentials first.
  const before = portal.store();
  delete before.admin.credentialRevision;
  core.write('portal',before);
  const grants = core.read('authorizations');
  const old = issue('--reset-mfa');
  const key = issue();
  assert.match(key, /^[0-9a-f]{64}$/);
  assert.ok(!JSON.stringify(core.read('admin-recovery')).includes(key));
  // Altering the MFA reset choice must invalidate a console-issued key.
  const savedRecord = core.read('admin-recovery');
  core.write('admin-recovery', {...savedRecord, resetMfa:true});
  await admin('recoverAdmin',params(key),403);
  core.write('admin-recovery',savedRecord);
  await admin('recoverAdmin',params(old),403);
  await user('recoverAdmin',params(key),403);
  await endpoint('admin',ip)('recoverAdmin',params(key),403);
  const time = Date.now;
  try {
    Date.now = () => time() + 11 * 60000;
    await admin('recoverAdmin',params(key),403);
  } finally { Date.now = time; }
  await admin('recoverAdmin',{...params(key),confirmPassword:'mismatch'},400);
  assert.deepEqual(portal.store(),before);
  const result = await admin('recoverAdmin',params(key));
  assert.deepEqual(result,{username:'test',resetMfa:false});
  assert.equal(portal.store().admin.secret,otp.secret.base32);
  assert.equal(core.read('admin-recovery'),undefined);
  assert.ok(!JSON.stringify(portal.store()).includes(key));
  // Even a restored copy of the spent record must fail after the password changes.
  core.write('admin-recovery',savedRecord);
  await admin('recoverAdmin',params(key),403);
  await admin('login',{username:'test',password:original},401);
  await admin('login',{username:'test',password:next},400);
  await admin('login',{username:'test',password:next,code:otp.generate({timestamp:Date.now()+30000})});
  const resetKey = issue('--reset-mfa');
  assert.ok((await admin('state')).data);
  const lockedOut = endpoint('admin',lan,'recovery');
  const newPassword = crypto.randomBytes(24).toString('hex');
  await lockedOut('recoverAdmin',{recoveryKey:resetKey,password:newPassword,confirmPassword:newPassword});
  assert.equal((await admin('state')).data,null);
  assert.equal((await lockedOut('state')).data,null);
  await lockedOut('login',{username:'test',password:newPassword});
  const after = portal.store();
  assert.equal(after.admin.secret,undefined);
  assert.equal(after.admin.last,undefined);
  for(const field of Object.keys(before).filter(k=>!['admin','audit'].includes(k)))
    assert.deepEqual(after[field],before[field],field);
  assert.equal(history.summary().audit[1].event,'adminPasswordAndMfaReset');
  assert.ok(history.summary().audit.some(x => x.event === 'adminPasswordReset'));
  assert.deepEqual(core.read('authorizations'),grants);

  // Offline fallback reopens the wizard without discarding users or apps.
  after.admin=null;
  core.write('portal',after);
  portal.init();
  assert.equal((await admin('state')).setup,true);
  await admin('setup',{...after,username:'restored',password:newPassword,setup:core.read('setup').key});
  assert.equal(core.read('setup'),undefined);
  assert.deepEqual(portal.store().users,before.users);
  assert.deepEqual(portal.store().apps,before.apps);
  await adminPasskeyTests(newPassword);
}

/** Exercise administrator credentials independently of the public device and grant paths. */
async function adminPasskeyTests(current) {
  const local = endpoint('admin', '192.168.7.21', 'security');
  const other = endpoint('admin', '192.168.7.22', 'other');
  const sign = authenticator(process.env.ADMIN_ORIGIN);
  const username = 'restored';
  const label = 'Test phone';
  const add = async () => {
    const options = await local('adminRegisterOptions', { current, label });
    assert.equal(options.rp.id, 'private.example.com');
    return { challenge: options.challenge, credential: sign(options.challenge, options.user.id) };
  };
  const assertion = async counter => {
    const { challenge } = await other('adminSignInOptions');
    return { challenge, credential: sign(challenge, null, counter) };
  };
  await local('adminRegisterOptions', { current, label }, 401);
  await endpoint('admin', ip)('adminSignInOptions', {}, 403);
  await user('adminSignInOptions', {}, 403);
  await local('login', { username, password: current });
  await local('adminRegisterOptions', { current: 'wrong', label }, 403);
  const abandoned = await add();
  await local('logout');
  await local('adminRegisterPasskey', abandoned, 401);
  await local('login', { username, password: current });
  await local('adminRegisterPasskey', abandoned, 403);
  const registration = await add();
  await local('adminRegisterPasskey', registration);
  const state = await local('state');
  assert.equal(state.data.adminPasskeys[0].label, label);
  assert.equal((await other('state')).requiresAdminCode, false);
  assert.equal((await user('state')).requiresAdminCode, undefined);
  assert.ok(!JSON.stringify(state).includes(registration.credential.id));
  assert.equal((await other('state')).data, null);
  const first = await assertion(1);
  await other('adminSignInPasskey', first);
  assert.ok((await other('state')).data.adminPasskeys[0].last);
  await other('adminSignInPasskey', first, 403);
  await other('logout');

  // Enabling MFA also protects existing passkeys. The same step cannot be used twice.
  const s = portal.store();
  const otp = new OTP.TOTP({ secret: new OTP.Secret({ size: 20 }) });
  s.admin.secret = otp.secret.base32;
  core.write('portal', s);
  await other('adminSignInPasskey', await assertion(2), 400);
  assert.equal((await other('state')).requiresAdminCode, true);
  assert.equal((await other('state')).requiresPasskeyCode, true);
  assert.equal((await user('state')).requiresPasskeyCode, undefined);
  const code = otp.generate();
  await other('adminSignInPasskey', { ...await assertion(2), code });
  const loginEvent = latest();
  assert.equal(loginEvent.passkey, label);
  assert.equal(loginEvent.method, 'Passkey + authenticator');
  assert.ok(!JSON.stringify(loginEvent).includes(registration.credential.id));
  await other('clearAudit', { current, confirm: 'CLEAR' }, 400);
  assert.equal(latest().event, 'adminSignInPasskey');
  const id = state.data.adminPasskeys[0].ref;
  await local('removeAdminPasskey', { id, current, code }, 401);
  const policy = { current, passkeyMfa: 'verified' };
  await other('passkeyMfa', policy, 400);
  const stale = await assertion(3);
  await other('passkeyMfa', { ...policy, code: otp.generate({ timestamp: Date.now() + 30000 }) });
  assert.equal(latest().event, 'passkeyMfa');
  assert.equal((await local('state')).data, null);
  assert.equal((await local('state')).requiresPasskeyCode, false);
  assert.equal((await local('state')).requiresAdminCode, true);
  await other('adminSignInPasskey', stale, 403);
  await local('login', { username, password: current, passkeyMfa: 'verified' }, 400);
  const { challenge } = await local('adminSignInOptions');
  await local('adminSignInPasskey', {
    challenge, credential: sign(challenge, null, 3, process.env.ADMIN_ORIGIN, 1),
  }, 403);
  const valid = await local('adminSignInOptions');
  await local('adminSignInPasskey', { challenge: valid.challenge, credential: sign(valid.challenge, null, 3) });
  assert.equal(latest().method, 'Passkey');
  await other('removeAdminPasskey', { id, current }, 400);
  const pending = await assertion(4);
  // Simulate the next fresh authenticator step without waiting for two real time windows.
  const next = portal.store();
  delete next.admin.last;
  core.write('portal', next);
  await other('removeAdminPasskey', { id, current, code: otp.generate() });
  assert.equal((await local('state')).data, null);
  assert.equal((await other('state')).hasAdminPasskeys, false);
  await other('adminSignInPasskey', pending, 403);

  const reset = async () => {
    const password = crypto.randomBytes(22).toString('hex');
    await other('recoverAdmin', { recoveryKey: portal.issueRecovery(true), password, confirmPassword: password });
    current = password;
  };
  await reset();
  const fresh = endpoint('admin', '192.168.7.23', 'fresh-admin');
  await fresh('login', { username, password: current });
  const options = await fresh('adminRegisterOptions', { current, label });
  await fresh('adminRegisterPasskey', {
    challenge: options.challenge, credential: sign(options.challenge, options.user.id),
  });
  const beforeRecovery = await assertion(4);
  await reset();
  await other('adminSignInPasskey', beforeRecovery, 403);
  assert.equal((await fresh('state')).hasAdminPasskeys, false);
  assert.equal((await fresh('state')).requiresAdminCode, false);
}
// #endregion

// #region Test lifecycle
server.listen(0, '127.0.0.1', async () => {
  url = 'http://127.0.0.1:' + server.address().port;
  try {
    await test();
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.close();
    history.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// #endregion
