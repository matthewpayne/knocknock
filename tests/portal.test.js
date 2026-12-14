'use strict';
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  http = require('node:http');
const crypto = require('node:crypto'),
  OTP = require('otpauth');
const dir = (process.env.DATA_DIR = fs.mkdtempSync('portal-test-'));
process.env.ADMIN_CIDRS = '192.168.7.0/24';
process.env.ADMIN_ORIGIN = 'https://private.example.com:8442';
const publicOrigin = (process.env.PORTAL_ORIGIN = 'https://portal.example.com:8442');
const core = require('../src/app'),
  portal = require('../src/portal');
const lan = '192.168.7.15',
  ip = '198.51.100.2',
  mobile = '203.0.113.18';
const route = core.engine(Date.now, portal.allowed, portal.store);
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
  return portal.handle(req, res, admin, req.headers.peer);
});
let url;
const cookies = {};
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
async function test() {
  await endpoint('admin', ip)('state', {}, 403);
  await admin('state', {}, 403, { origin: publicOrigin });
  assert.equal((await admin('state')).setup, true);
  const initial = core.read('portal');
  assert.equal(initial.brand.title, 'knocknock');
  initial.brand.title = 'KnockKnock';
  core.write('portal', initial);
  assert.equal((await user('state')).brand.title, 'knocknock');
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
  assert.equal((await user('state')).brand.title, 'Demo');
  assert.ok(!fs.existsSync(dir + '/setup.json'));
  await admin('setup', { ...settings, username: 'test', password, setup: 'invalid' }, 403);
  await admin('settings', { ...settings, days: 120 });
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
  const id = data.users[0].id;
  const invitation = (await admin('invite', { id })).invitation;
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
  await user('enroll', { invite, pin: '12345' }, 400);
  await user('enroll', { invite, pin: '125764' });
  await user('enroll', { invite, pin: '125764' }, 403);
  await admin('copyInvite', { id: pending.id }, 410);
  assert.deepEqual((await user('state')).account.apps, preview.account.apps);
  assert.equal(verify(ip), 204);
  assert.equal(verify(ip, 'other'), 403);
  assert.equal((await roam('state')).account.apps.length, 0);
  await roam('knock', { pin: '000000' }, 403);
  await roam('knock', { pin: '125764' });
  assert.equal(verify(ip), 403);
  assert.equal(verify(mobile), 204);
  assert.equal(route(false, 'POST', '/api/v1/knock', { authorization: 'Bearer ' + bearer }, ip)[0], 200);
  assert.equal(verify(ip), 204);
  assert.equal(verify(mobile), 204);
  process.env.PERMANENT_IPS = '192.168.7.0/24';
  assert.equal(verify(lan), 204);
  await admin('pause');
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
  assert.equal(verify(mobile), 403);
  assert.equal(verify(ip), 204);
  await admin('user', { ...profile, id, pin: '000027', policy: 'tap' });
  const second = (await admin('invite', { id })).invitation.split('#invite=')[1];
  await roam('enroll', { invite: second, pin: '100000' }, 403);
  await roam('enroll', { invite: second, pin: '000027' });
  await roam('disconnect');
  assert.equal(verify(mobile), 403);
  await roam('knock');
  assert.equal(verify(mobile), 204);
  await roam('forget');
  assert.equal(verify(mobile), 403);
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
  console.log('Portal checks passed');
}
server.listen(0, '127.0.0.1', async () => {
  url = 'http://127.0.0.1:' + server.address().port;
  try {
    await test();
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
