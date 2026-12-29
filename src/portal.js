// SPDX-License-Identifier: MIT
/**
 * @file Knocknock user and administration portal services.
 * The server chooses the listener role. Project private records into response
 * models before returning them to a browser. See docs/PORTALS.md and SECURITY.md.
 */

/**
 * Private storage shapes. Timestamps use epoch milliseconds unless specified.
 * @typedef {Object} PortalState
 * @property {1} version
 * @property {AdminAccount|null} admin
 * @property {PortalUser[]} users
 * @property {Device[]} devices
 * @property {Application[]} apps
 * @property {Invitation[]} invites
 * @property {AuditEntry[]} audit - Legacy import only. Empty after migration.
 * @property {AccessRequest[]} [requests]
 * @property {CountryPolicy} [countryPolicy]
 * @property {{response:string,audit:boolean,templates:object[]}} [denials]
 * @property {boolean} [paused]
 * @property {number} days - Default remembered device lifetime.
 * @property {number} daysMax - Device limit per user.
 * @property {object} brand
 * @property {{light:ThemePalette, dark:ThemePalette}} [brand.palettes]
 */
/** @typedef {{name:string, password:string, secret?:string, last?:number,
 *   credentialRevision?:string, passkeyMfa?:string, passkeys?:AdminPasskey[]}} AdminAccount */
/** @typedef {Passkey & {ref:string, label:string}} AdminPasskey */
/** @typedef {{ip:string, device:string, until:number}} AccessGrant */
/**
 * @typedef {Object} PortalUser
 * @property {string} id
 * @property {string} name
 * @property {string} email
 * @property {boolean} enabled
 * @property {string[]} apps - Assigned scope IDs.
 * @property {'pin'|'tap'|'invite'} policy
 * @property {string} [pin] - Salted verifier.
 * @property {number} days - Zero inherits the portal default.
 * @property {number} hours - Zero inherits the grant duration.
 * @property {AccessGrant} [grant] - At most one current IP per account.
 */
/**
 * @typedef {{id:string, uid:string, digest:string, name:string, created:number,
 *   until:number, last?:number, ip?:string, passkey?:Passkey}} Device
 */
/** @typedef {{id:string, publicKey:string, counter:number, created:number, last?:number}} Passkey */
/**
 * @typedef {{id:string, slug:string, name:string, url:string, icon:string,
 *   description:string, order:number, enabled:boolean, newTab:boolean}} Application
 */
/** @typedef {{uid:string, id:string, until:number, digest:string, recoverable?:boolean}} Invitation */
/**
 * @typedef {{ref:string, email:string, ip:string, device:string, message:string,
 *   at:number, until:number, related?:Array<{ip:string,ref:string}>}} AccessRequest
 */
/**
 * @typedef {{mode:'off'|'allow'|'deny', countries:string[], unknown:boolean,
 *   monitor:boolean, override:boolean}} CountryPolicy
 */
/**
 * @typedef {{soft:string, paper:string, ink:string, mute:string, line:string,
 *   accent:string, button:string, chrome:string}} ThemePalette
 */
/** @typedef {{at:number, event:string, ip:string, who:string, actor?:string, device?:string,
 *   method?:string, grantIp?:string, previousIp?:string, until?:number, passkey?:string}} AuditEntry */
/** @typedef {{digest:string, expires:number, resetMfa:boolean}} RecoveryRecord */
'use strict';
const dnsCommand = require('./device-dns');

// #region Dependencies and process-local state
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const network=require('./network'), geo=require('./geo');
const domains=require('./domains');
const pending=s=>(s.requests||[]).filter(r=>r.until>Date.now());
const updates = require('./updates');
const history = require('./audit');
const denials = require('./denials');
const webauthn = require('@simplewebauthn/server');
const challenges = new Map();
const adminChallenges = new Map();
const OTP = require('otpauth'),
  QR = require('qrcode');
const { settingsEnvelope, wifiEnvelope, dir, hash, read, write, valid, validate, effective, permanentRules } = require('./app');
const day = 86400000,
  minute = 60000;
const id = () => crypto.randomBytes(16).toString('hex');
const token = () => crypto.randomBytes(32).toString('hex');
const sessions = new Map(),
  attempts = new Map();
const cookieName = (admin) => (admin ? '__Host-kk-admin' : '__Host-kk-device');
const iconDir = path.join(path.dirname(require.resolve('@fluentui/svg-icons/package.json')), 'icons');
const fluent = new Set(
  fs
    .readdirSync(iconDir)
    .filter((name) => /^[a-z0-9_]+_24_regular\.svg$/.test(name))
    .map((name) => name.replace(/_24_regular\.svg$/, '')),
);
// #endregion

// #region Browser assets and response policy
/** Accept a known catalog identifier or validate an uploaded raster image. */
function appIcon(value) {
  if (typeof value === 'string' && value.startsWith('fluent:')) {
    check(fluent.has(value.slice(7)), 'Choose an available Fluent icon');
    return value;
  }
  return asset(value);
}
const files = {
  '/icons.js': ['../public/js/icons.js', 'text/javascript'],
  '/fluent-license.txt': ['../licenses/FLUENT-LICENSE.txt', 'text/plain; charset=utf-8'],
  '/ui.js': ['../public/js/ui.js', 'text/javascript'],
  '/style.css': ['../public/css/style.css', 'text/css'],
};
const sizes = { '/favicon-16x16.png': 16, '/favicon-32x32.png': 32, '/favicon.ico': 32,
  '/apple-touch-icon.png': 180, '/icon-192.png': 192, '/icon-512.png': 512 };
const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
/** Check required PNG dimensions before replacing all browser icons together. */
function validateIcons(icons) {
  const result = {};
  for (const size of new Set(Object.values(sizes))) {
    const value = icons?.[size];
    check(typeof value === 'string' && value.length < 8 * size * size + 4096, 'Invalid icon size');
    const bytes = Buffer.from(value, 'base64');
    check(bytes.length > 32 && bytes.subarray(0,16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
      bytes.readUInt32BE(16) === size && bytes.readUInt32BE(20) === size, 'Invalid PNG dimensions');
    result[size] = bytes.toString('base64');
  }
  return result;
}
/** Serve branded HTML, metadata and fixed icon paths. Return false for unhandled URLs. */
function webAsset(url, res, b) {
  const title = b.pageTitle || b.title;
  const palette = b.palettes?.[b.theme === 'dark' ? 'dark' : 'light'];
  const colour = palette?.chrome || b.accent;
  const send = (type, data) => {
    res.setHeader('Content-Type', type);
    res.end(data);
    return true;
  };
  if (url === '/') {
    const safe = title.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    return send('text/html; charset=utf-8', html.replace('content="#12765b"', () => 'content="' + colour + '"')
      .replace('<title>Knocknock</title>', () => '<title>' + safe + '</title>'));
  }
  if (url === '/robots.txt') return send('text/plain; charset=utf-8', 'User-agent: *\nAllow: /\n');
  if (url === '/manifest.webmanifest') return send('application/manifest+json', JSON.stringify({
    name: title, short_name: b.title, start_url: '/', scope: '/', display: 'standalone',
    background_color: palette?.soft || (b.theme === 'dark' ? '#0a1816' : '#f2f5f3'),
    theme_color: colour, icons: [192,512].map(n => ({
      src: '/icon-' + n + '.png', sizes: n + 'x' + n, type: 'image/png',
    })),
  }));
  if (!Object.hasOwn(sizes, url)) return false;
  const size = sizes[url];
  const custom = read('icons', {})[size];
  const png = custom ? Buffer.from(custom, 'base64') :
    fs.readFileSync(path.join(__dirname, '../public/images/knock-' + size + '.png'));
  if (url !== '/favicon.ico') return send('image/png', png);
  const header = Buffer.from('00000100010020200000010020000000000016000000', 'hex');
  header.writeUInt32LE(png.length, 14);
  return send('image/x-icon', Buffer.concat([header, png]));
}
/** Copy only supported hex colour fields. Older settings may omit both palettes. */
function palettes(input) {
  if (input === undefined) return undefined;
  const result = {};
  for (const mode of ['light','dark']) {
    result[mode] = {};
    for (const key of ['soft','paper','ink','mute','line','accent','button','chrome']) {
      const value = input?.[mode]?.[key];
      check(typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value), 'Check the portal colours');
      result[mode][key] = value;
    }
  }
  return result;
}
/**
 * Apply privacy and browser isolation headers shared by the listeners.
 * @param {import('node:http').ServerResponse} res
 * @returns {void}
 */
function securityHeaders(res) {
  res.setHeader('X-Robots-Tag', 'noindex, nofollow, nosnippet, noimageindex');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), display-capture=()');
}

// #endregion

// #region Input validation and secrets
/** Reject an invalid action with a status and a message suitable for the admin UI. */
function check(ok, message = 'Request denied', code = 400) {
  if (!ok) throw Object.assign(Error(message), { status: code });
}
/** Validate the type and trimmed length of a submitted string. */
function text(x, max = 80) {
  check(typeof x === 'string' && x.trim().length <= max, 'Check text length');
  return x.trim();
}
/** Require an integer within inclusive configuration bounds. */
function num(x, min, max) {
  check(Number.isInteger(x) && x >= min && x <= max, 'Expected a number from ' + min + ' to ' + max);
  return x;
}
/** Require an HTTPS origin without an application path, query or fragment. */
function origin(s) {
  const u = link(s);
  check(new URL(u).href === new URL(u).origin + '/', 'Use only the HTTPS origin');
  return new URL(u).origin;
}
/** Parse an absolute HTTPS URL and reject embedded credentials. */
function link(s) {
  let u;
  try {
    u = new URL(text(s, 1024));
  } catch {
    check(false, 'Enter a valid HTTPS URL');
  }
  check(u.protocol === 'https:' && !u.username && !u.password, 'Only HTTPS links are supported');
  return u.href;
}
/** Allow an empty contact field. Valid address syntax proves no ownership. */
function mail(s) {
  s = text(s, 254);
  check(!s || /^[a-z0-9._+-]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(s), 'Check email address');
  return s;
}
/** Bound stored image size and restrict data URLs to supported raster formats. */
function asset(s) {
  if (!s) return '';
  check(
    typeof s === 'string' &&
      s.length <= 350000 &&
      /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/.test(s),
    'Use a PNG, JPEG or WebP under 250 KB',
  );
  return s;
}
/** Derive a salted scrypt verifier for a password, PIN or challenge answer. */
function seal(secret, salt = id()) {
  return (
    salt +
    ':' +
    crypto.scryptSync(secret, salt, 32, { N: 32768, r: 8, p: 2, maxmem: 67108864 }).toString('hex')
  );
}
/** Recompute the verifier with the stored salt and compare equal-length buffers. */
function same(secret, saved) {
  return (
    typeof secret === 'string' &&
    secret.length <= 128 &&
    !!saved &&
    crypto.timingSafeEqual(Buffer.from(saved), Buffer.from(seal(secret, saved.split(':')[0])))
  );
}
/** Count attempts in a fixed window per key. Counters live only in this process. */
function throttle(key, max = 5, span = 15 * minute) {
  const now = Date.now();
  let x = attempts.get(key);
  if (!x || x.end <= now) {
    if (attempts.size > 4096) for (const [k, v] of attempts) if (v.end <= now) attempts.delete(k);
    check(attempts.size < 8192, 'Try again later', 429);
    x = { n: 0, end: now + span };
    attempts.set(key, x);
  }
  check(++x.n <= max, 'Too many attempts. Try later.', 429);
}
/** Keep the six digits as text to preserve leading zeros. */
function pin(x) {
  check(typeof x === 'string' && /^\d{6}$/.test(x), 'Enter six digits');
  return x;
}
/** Check the admin password length before deriving a fresh verifier. */
function password(x) {
  check(typeof x === 'string' && x.length >= 14 && x.length <= 128, 'Use 14–128 characters');
  return seal(x);
}
// #endregion

// #region Portal storage and invitations
/**
 * Read portal state and normalize legacy default titles in memory.
 * @returns {PortalState}
 * @throws {Error} On an unsupported version or missing core collection.
 */
function store() {
  const s = read('portal');
  if (!s || s.version !== 1 || !Array.isArray(s.users) || !Array.isArray(s.devices) || !Array.isArray(s.apps))
    throw Error('Invalid portal data');
  if (s.brand && !s.brand.titleExplicit && ['knocknock', 'KnockKnock'].includes(s.brand.title)) s.brand.title = 'Knocknock';
  return s;
}
// A per-installation secret lets an administrator reconstruct a pending link
// without storing the bearer token in the portal database or returning it in lists.
/** Recreate a pending link from immutable invitation fields and the installation key. */
function invitationToken(i) {
  const secret = fs.readFileSync(path.join(dir, 'invitation.key'));
  check(secret.length === 32, 'Invalid invitation key. Restore it from backup.', 500);
  return crypto
    .createHmac('sha256', secret)
    .update(JSON.stringify([i.id, i.uid, i.until]))
    .digest('hex');
}
/**
 * Provision missing portal state, the invitation key and first-run setup key.
 * @returns {void}
 * @throws {Error} On storage failure or invalid portal data.
 */
function init() {
  const ranges = managementRanges();
  if (!ranges.length) console.warn('ADMIN_CIDRS is empty. Management access is denied.');
  for (const warning of managementWarnings(ranges)) {
    console.warn('ADMIN_CIDRS', warning.range, warning.message);
  }
  const keyFile = path.join(dir, 'invitation.key');
  if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.randomBytes(32), { flag: 'wx', mode: 0o600 });
  if (!fs.existsSync(path.join(dir, 'portal.json'))) {
    if (
      fs.existsSync(path.join(dir, 'config.json')) &&
      !fs.existsSync(path.join(dir, 'config.pre-portal.json'))
    )
      fs.copyFileSync(
        path.join(dir, 'config.json'),
        path.join(dir, 'config.pre-portal.json'),
        fs.constants.COPYFILE_EXCL,
      );
    write('portal', {
      version: 1,
      admin: null,
      brand: {
        title: 'Knocknock',
        message: 'Secure access to your applications',
        accent: '#12765b',
        theme: 'light',
        support: '',
        logo: '',
        background: '',
        footer: '',
      },
      days: 90,
      daysMax: 5,
      users: [],
      devices: [],
      apps: [],
      invites: [],
      audit: [],
    });
  }
  const snapshot = store();
  history.init(dir, snapshot.audit || []);
  if (snapshot.audit?.length) {
    snapshot.audit = []; // Keep the empty legacy field for rollback compatibility.
    write('portal', snapshot);
  }
  if (!snapshot.admin && !fs.existsSync(path.join(dir, 'setup.json'))) write('setup', { key: token() });
}
/** Commit the portal operation first. History is stored separately from authorization state. */
function log(s, event, ip, who = '', details = {}) {
  write('portal', s);
  history.record(event, ip, who, details);
}
// #endregion

// #region Device grants and browser views
/** Convert the user override or inherited device lifetime from days to milliseconds. */
function lifetime(s, u) {
  return (u.days || s.days) * day;
}
/** Check ownership and both expiry bounds so a shorter retention policy takes effect. */
function live(s, d, u) {
  return d.uid === u.id && d.until > Date.now() && d.created + lifetime(s, u) > Date.now();
}
/**
 * Match one user independently of pause and network policy for diagnostics.
 * @param {PortalState} s
 * @param {PortalUser} u
 * @param {string} ip - Trusted client address.
 * @param {string} app - Application scope.
 * @returns {boolean} Whether an enabled user has a matching grant and live device.
 */
function hasGrant(s, u, ip, app) {
  return u.enabled && u.apps.includes(app) && u.grant?.ip === ip &&
    u.grant.until > Date.now() &&
    s.devices.some(d => d.id === u.grant.device && live(s, d, u));
}
/**
 * Check the browser grant branch of ForwardAuth after network evaluation.
 * @param {string} ip
 * @param {string} app
 * @param {PortalState} [s] - Reuse the request snapshot when available.
 * @returns {boolean} Whether any portal user authorizes the address and scope.
 */
function allowed(ip, app, s = store()) {
  return !s.paused && s.users.some(u => hasGrant(s, u, ip, app));
}
/** Remove a browser and revoke the grant only if this device still owns it. */
function removeDevice(s, d) {
  s.devices = s.devices.filter((x) => x.id !== d.id);
  const u = s.users.find((x) => x.id === d.uid);
  if (u?.grant?.device === d.id) delete u.grant;
}
/** Return visible tiles in display order. ForwardAuth checks permissions separately. */
function launcher(s, u) {
  return s.apps.filter((a) => a.enabled && u.apps.includes(a.slug)).sort((a, b) => a.order - b.order);
}
/** Expose the calling browser’s account view and hide tiles until authorized. */
function publicInfo(s, key, ip) {
  if (s.paused) return { brand: s.brand, ready: true, paused: true, account: null };
  const d = s.devices.find((d) => d.digest === key);
  const u = d && s.users.find((u) => u.enabled && live(s, d, u));
  const active = u && u.grant?.ip === ip && u.grant.device === d.id && u.grant.until > Date.now();
  return {
    brand: s.brand,
    ready: !!s.admin,
    prompt: !u && s.admin && s.requestGate?.enabled ? s.requestGate.prompt : '',
    ip,
    account: u
      ? {
          name: u.name,
          policy: u.policy,
          hasPasskey: !!d.passkey,
          expires: active ? u.grant.until : null,
          rememberUntil: Math.min(d.until, d.created + lifetime(s, u)),
          apps: active ? launcher(s, u) : [],
        }
      : null,
  };
}
/**
 * List unexpired sources separately, even when several authorize the same address.
 * SECURITY: Rebuild this list on revoke to reject stale selections and permanent CIDR matches.
 */
function activeAllows(s, config, grants, permanent) {
  const now = Date.now(), entries = [];
  function add(kind, source, name, ip, apps, until, revision, owner) {
    const ref = hash(JSON.stringify([kind, source, ip, until, revision]));
    entries.push({ ref, kind, source, name, owner, ip, apps, until, permanent: permanent.matches(ip) });
  }
  for (const u of s.users) {
    if (!u.enabled || !u.apps.length || !(u.grant?.until > now)) continue;
    const d = s.devices.find(x => x.id === u.grant.device && live(s, x, u));
    if (d) add('Browser', u.id, u.name + ' · ' + d.name, u.grant.ip, u.apps,
      Math.min(u.grant.until, d.until, d.created + lifetime(s, u)), [d.id, u.grant.until]);
  }
  for (const k of config.users) {
    const apps = domains.scopes(s, k);
    if (!apps.length) continue;
    const g = grants.find(x => x.digest === k.digest && x.revision === k.revision &&
      Number.isSafeInteger(x.until) && x.until > now && x.until <= now + 720 * 3600000);
    if (g) add('API key', k.name, k.name, g.ip, apps, g.until, [k.digest, k.revision], domains.owner(s,k));
  }
  for (const d of s.domains || []) {
    if (d.mode === 'monitor' || !domains.active(s, d, now)) continue;
    for (const record of Object.values(d.records)) {
      if (!(record.validUntil > now)) continue;
      for (const ip of record.ips)
        add('DNS', d.id, d.host, ip, domains.scopes(s, d),
          Math.min(record.validUntil, d.expires || Infinity), [d.revision, record.validUntil], domains.owner(s,d));
    }
  }
  return entries;
}

/** Retire only the selected grant. Keep the device, API key or domain available for renewal. */
function revokeAllow(s, ref) {
  const config = read('config');
  const permanent = permanentRules(effective().permanent_ips);
  const entry = activeAllows(s, config, read('authorizations'), permanent).find(x => x.ref === ref);
  check(entry, 'Grant changed or expired. Refresh and try again.', 409);
  check(!entry.permanent, 'This address is permanently allowed.', 403);
  if (entry.kind === 'Browser') {
    delete s.users.find(u => u.id === entry.source).grant;
  } else if (entry.kind === 'API key') {
    // ForwardAuth checks the current revision against its in-memory grant on every request.
    config.users.find(k => k.name === entry.source).revision = id();
    write('config', validate(config));
  } else {
    const d = s.domains.find(x => x.id === entry.source);
    for (const record of Object.values(d.records))
      record.ips = record.ips.filter(ip => ip !== entry.ip);
    d.revision = id(); // Discard any lookup already in flight.
  }
  return entry;
}

// Local development checkouts may omit the generated package.
function firmwareVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname,'../firmware/dist/manifest.json'),'utf8'));
    if (pkg.board === 'esp32-c3-supermini' && /^\d+\.\d+\.\d+$/.test(pkg.version)) return pkg.version;
  } catch { /* An unavailable installer must never block administration. */ }
}

/** Build the signed-in view without PIN verifiers, bearer digests or MFA secrets. */
function adminInfo(s, management) {
  const c = read('config'),
    grants = read('authorizations'),
    current = effective();
  return {
    brand: s.brand,
    url: s.url,
    days: s.days,
    daysMax: s.daysMax,
    paused: !!s.paused,
    build: updates.installed,
    firmware: firmwareVersion(),
    management,
    username: s.admin.name,
    mfa: !!s.admin.secret,
    requiresPasskeyCode: requiresPasskeyCode(s.admin),
    adminPasskeys: (s.admin.passkeys || []).map(({ ref, label, created, last }) =>
      ({ ref, label, created, last })),
    users: s.users.map(({ pin, ...u }) => ({ ...u, hasPin: !!pin })),
    apps: s.apps,
    devices: s.devices.filter((d) => s.users.some((u) => live(s, d, u)))
      .map(({ digest, passkey, ...d }) => d),
    passkeys: s.devices.filter(d => d.passkey).map(({ id, uid, name, passkey }) => ({
      id, uid, name, created: passkey.created, last: passkey.last,
    })),
    invites: s.invites.filter((x) => x.until > Date.now()).map(({ digest, ...x }) => x),
    ...history.summary(),
    blocks:network.list(), geo:geo.status(), countryPolicy:s.countryPolicy,
    denials: s.denials || denials.defaults,
    requests:pending(s), requestGate:{enabled:s.requestGate?.enabled,prompt:s.requestGate?.prompt},
    settings: c.settings,
    ips: c.permanent_ips,
    effective: current.settings,
    activeIPs: current.permanent_ips,
    activeAllows: activeAllows(s, c, grants, permanentRules(current.permanent_ips)),
    diagnosticApps: network.applications(s, current),
    ...domains.info(s),
    keys: c.users.map((k) => {
      const effective = domains.scopes(s,k);
      const seen = grants.find(x => x.digest === k.digest && x.revision === k.revision);
      const g = effective.length && seen?.until > Date.now() ? seen : undefined;
      const command = k.command?.revision === k.revision ? k.command : undefined;
      // Permission changes retire the old grant immediately. Keep only the
      // last report visible so a combined edit can still be cancelled.
      const report = seen || (command?.action === 'settings' && command.until > Date.now() &&
        grants.find(x => x.digest === k.digest));
      const companion = report?.device && {
        ...report.device, editOutcome:report.editOutcome, wifiOutcome:report.wifiOutcome, dnsOutcome:report.dnsOutcome, boot:undefined, seenAt:report.seenAt, nextAt:report.nextAt, ip:report.ip,
        command: command && {action:command.action, until:command.until,
          sentAt:report.sentId === command.id ? report.sentAt : undefined},
      };
      return { name:k.name, deviceName:k.deviceName || k.name, apps:k.apps, uid:k.uid, inherit:k.inherit, effective,
        owner:domains.owner(s,k), ip:g?.ip, until:g?.until, companion };
    }),
  };
}
// #endregion

// #region Admin sessions and settings
/** Keep public and management sessions separate with host-only cookies. */
function setCookie(res, admin, value, seconds) {
  res.setHeader(
    'Set-Cookie',
    cookieName(admin) + '=' + value + '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + seconds,
  );
}
/** Issue a 30-minute admin session and retain only its token digest in memory. */
function authenticate(res) {
  const t = token();
  for (const [k, v] of sessions) if (v.end < Date.now()) sessions.delete(k);
  sessions.set(hash(t), { end: Date.now() + 30 * minute });
  setCookie(res, true, t, 1800);
}
/** Build the authenticator configuration used for enrollment and sign-in. */
function otp(secret) {
  return new OTP.TOTP({
    issuer: 'knocknock',
    label: 'Administrator',
    secret: OTP.Secret.fromBase32(secret),
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
  });
}
/** Existing enrollments stay strict. Only a verified administrator assertion can use this exception. */
function requiresPasskeyCode(admin) {
  return !!admin?.secret && admin.passkeyMfa !== 'verified';
}
/** Check an enrolled factor and advance the accepted time step to prevent reuse. */
function factor(a, code) {
  if (!a.secret) return;
  const now = Date.now(),
    delta = otp(a.secret).validate({ token: pin(code), timestamp: now, window: 1 });
  const step = Math.floor(now / 30000) + delta;
  check(delta !== null && step > (a.last || 0), 'Invalid or already used authenticator code', 401);
  a.last = step;
}
/** Validate a nonempty list of application identifiers. */
function scopes(b) {
  check(
    Array.isArray(b) && b.length > 0 && b.every((x) => typeof x === 'string' && valid(x)),
    'Choose at least one application',
  );
  return [...new Set(b)];
}
// #region Management network diagnostics
/** Parse the same environment entries for access checks and the signed-in overview. */
function managementRanges() {
  return (process.env.ADMIN_CIDRS || '').split(',').map(x => x.trim()).filter(Boolean);
}

/**
 * Review each entire subnet, including entries unrelated to the current login.
 * Prefix thresholds are advisory. They never replace the independent LAN check.
 * @param {string[]} ranges - Configured ADMIN_CIDRS entries.
 * @returns {Array<{range:string,message:string}>} Findings safe for local logs and admin UI.
 */
function managementWarnings(ranges) {
  const warnings = [];
  for (const [index, range] of ranges.entries()) {
    try {
      permanentRules([range]);
    } catch {
      warnings.push({range: 'Entry ' + (index + 1), message: 'Invalid IP or CIDR. Check the management configuration.'});
      continue;
    }
    const [ip, prefix] = range.split('/');
    const v6 = ip.includes(':');
    const bits = prefix === undefined ? (v6 ? 128 : 32) : Number(prefix);
    // A private base address alone is insufficient. The prefix must stay inside its private block.
    const minimum = v6 ? 7 : ip.startsWith('10.') ? 8 : ip.startsWith('172.') ? 12 : 16;
    if (!onLAN(ip) || bits < minimum) {
      warnings.push({range, message: 'Includes addresses outside private management space. The LAN check still applies. Narrow this entry.'});
    } else if (bits < (v6 ? 64 : 24)) {
      warnings.push({range, message: 'Broad private network. Confirm every included subnet needs management access.'});
    }
  }
  return warnings;
}

/** Describe this authorized request without exposing raw forwarded headers or inferring outside reachability. */
function managementHealth(req, ip, proxy) {
  const ranges = managementRanges();
  const forwarded = (req.headers['x-forwarded-for'] || '').split(',').filter(x => x.trim());
  return {
    client: ip,
    proxy: proxy || null,
    peer: req.socket.remoteAddress,
    forwardedCount: forwarded.length,
    https: req.headers['x-forwarded-proto'] === 'https',
    ranges,
    matching: ranges.filter(range => permanentRules([range]).matches(ip)),
    warnings: managementWarnings(ranges),
  };
}
// #endregion

/** Limit management clients to private IPv4 and unique-local IPv6 ranges. */
function onLAN(ip) {
  // Defense in depth: an overly broad operator setting must not admit WAN addresses.
  return (
    ip.startsWith('10.') ||
    ip.startsWith('192.168.') ||
    /^172\.(1[6-9]|2[0-9]|3[01])\./.test(ip) ||
    /^f[cd][\da-f]{2}:/i.test(ip)
  );
}
/** Validate portal origin, device limits and branding for setup or settings updates. */
function settings(s, b) {
  const url = origin(b.url);
  check(
    new URL(url).hostname !== new URL(process.env.ADMIN_ORIGIN).hostname,
    'Use different hostnames for admin and user portals',
  );
  check(url === origin(process.env.PORTAL_ORIGIN || url), 'URL must match PORTAL_ORIGIN');
  s.url = url;
  s.days = num(b.days, 1, 365);
  s.daysMax = num(b.daysMax, 1, 50);
  const a = b.brand;
  check(
    a && /^#[0-9a-f]{6}$/i.test(a.accent) && ['auto', 'dark', 'light'].includes(a.theme),
    'Check appearance',
  );
  s.brand = {
    title: text(a.title, 60) || 'Knocknock',
    titleExplicit: true,
    pageTitle: text(a.pageTitle ?? '', 100),
    message: text(a.message, 180),
    footer: text(a.footer, 160),
    support: mail(a.support),
    accent: a.accent,
    palettes: palettes(a.palettes),
    theme: a.theme,
    logo: asset(a.logo),
    background: asset(a.background),
  };
}
// #endregion

// #region Console recovery
// The console writes a separate record so it cannot overwrite concurrent portal changes.
// Changing credentials also invalidates outstanding keys, even if cleanup fails.
/** Bind the recovery key to this credential set, expiry and console-selected MFA flag. */
function recoveryDigest(admin, value, expires, resetMfa) {
  // A random revision changes with credentials, never with routine logins.
  // Existing installations use a stable marker until their next credential
  // change so the console never needs to rewrite the running portal's data.
  const revision = admin.credentialRevision ?? 'legacy';
  return crypto.createHmac('sha256', Buffer.from(value, 'hex'))
    .update(JSON.stringify(['admin-recovery-v3', admin.name, revision, expires, resetMfa]))
    .digest('hex');
}
/**
 * Replace the previous recovery record without changing the administrator account.
 * @param {boolean} [resetMfa=false] - Clear MFA only on successful redemption.
 * @returns {string} Single-use key for the trusted console, valid for ten minutes.
 * @throws {Error} If setup is incomplete or the record cannot be written.
 */
function issueRecovery(resetMfa = false) {
  const { admin } = store();
  check(admin?.password, 'Complete initial setup before requesting recovery.');
  const value = token();
  const expires = Date.now() + 10 * minute;
  write('admin-recovery', { expires, resetMfa, digest: recoveryDigest(admin, value, expires, resetMfa) });
  return value;
}
/** Redeem the key, persist a replacement verifier and invalidate administrator sessions. */
function recoverAdmin(s, b, ip) {
  throttle('recovery:' + ip, 8);
  const record = read('admin-recovery');
  const now = Date.now();
  const value = text(b.recoveryKey, 64);
  check(s.admin && record && /^[a-f0-9]{64}$/.test(value) &&
    Number.isSafeInteger(record.expires) && record.expires > now && record.expires <= now + 10 * minute &&
    typeof record.resetMfa === 'boolean' && /^[a-f0-9]{64}$/.test(record.digest) &&
    crypto.timingSafeEqual(Buffer.from(record.digest), Buffer.from(
      recoveryDigest(s.admin, value, record.expires, record.resetMfa))),
    'Invalid or expired recovery key', 403);
  check(b.password === b.confirmPassword, 'Passwords must match');
  s.admin.password = password(b.password);
  delete s.admin.passkeys;
  s.admin.credentialRevision = token();
  if (record.resetMfa) {
    delete s.admin.secret;
    delete s.admin.passkeyMfa;
    delete s.admin.last;
  }
  log(s, record.resetMfa ? 'adminPasswordAndMfaReset' : 'adminPasswordReset', ip, s.admin.name);
  sessions.clear();
  attempts.delete('admin:' + ip);
  attempts.delete('admin-total');
  attempts.delete('recovery:' + ip);
  try { fs.rmSync(path.join(dir, 'admin-recovery.json'), { force: true }); }
  catch { console.warn('Unable to remove spent recovery record'); }
  return { username: s.admin.name, resetMfa: record.resetMfa };
}
// #endregion

// #region Management actions
/** Only stored template IDs and built-in choices may be assigned to a rule. */
function denialMode(s, mode, inherit = false) {
  check(mode === 'standard' || mode === 'stealth' || (inherit && mode === 'inherit') ||
    s.denials?.templates.some(t => t.id === mode), 'Choose an available portal response');
  return mode;
}

function ruleResponse(s, b, previous) {
  return {
    response: denialMode(s, b.response ?? previous?.response ?? 'inherit', true),
    publicReason: text(b.publicReason ?? previous?.publicReason ?? '', 240),
  };
}

/** Treat the administrator's message as plain text, including during preview. */
function denialTemplate(b) {
  const heading = text(b.heading, 100), message = text(b.message, 1500);
  check(heading && message && [403, 404, '403', '404'].includes(b.status),
    'Enter a heading, message and status');
  for (const token of (heading + ' ' + message).match(/%[a-z_]+%/gi) || [])
    check(/^%(site|reason|status|ip|country|support)%$/i.test(token), 'Unknown variable ' + token);
  return { heading, message, status: Number(b.status) };
}

/**
 * Validate and update the in-memory account. The caller commits the entire
 * operation, including any request and invitation changes, before recording the event.
 */
function saveUser(s, b, user) {
  check(!b.id || user, 'Unknown account');
  const name = text(b.name);
  check(name && !s.users.some((u) => u.name === name && u.id !== b.id), 'Enter a unique display name');
  check(['pin', 'tap', 'invite'].includes(b.policy), 'Invalid return policy');
  const apps = scopes(b.apps);
  check(
    apps.every((a) => s.apps.some((x) => x.slug === a)),
    'Unknown application',
  );
  const u = {
    ...user,
    id: user?.id || id(),
    name,
    email: mail(b.email),
    policy: b.policy,
    apps,
    enabled: b.enabled === true,
    days: num(b.days, 0, 365),
    hours: num(b.hours, 0, 720),
  };
  if (b.resetPin === true) delete u.pin;
  if (b.pin) u.pin = seal(pin(b.pin));
  if (!u.enabled || b.pin || b.resetPin === true || user?.policy !== u.policy) {
    s.devices = s.devices.filter((d) => d.uid !== u.id);
    s.invites = s.invites.filter((i) => i.uid !== u.id);
    delete u.grant;
  }
  if (user && JSON.stringify(user.apps) !== JSON.stringify(apps)) delete u.grant;
  s.users = s.users.filter((x) => x.id !== u.id).concat(u);
  return u;
}

/**
 * Dispatch management operations after listener and origin checks.
 * Only setup, sign-in and recovery may proceed without an existing session.
 * Mutations reaching the final log call are saved before the event is recorded.
 */
function adminAction(s, b, ip, session, key, res) {
  if (b.action === 'recoverAdmin') return recoverAdmin(s, b, ip);
  const now = Date.now(),
    action = b.action;
  if (action === 'setup' || action === 'login') {
    throttle('admin:' + ip);
    throttle('admin-total', 30);
    if (action === 'setup') {
      check(!s.admin && read('setup', {}).key === b.setup && !!b.setup, 'Invalid setup key', 403);
      const name = text(b.username, 48);
      check(name, 'Enter a username');
      settings(s, b);
      s.admin = { name, password: password(b.password), credentialRevision: token() };
    } else {
      check(
        s.admin && same(b.password, s.admin.password) && s.admin.name === b.username,
        'Invalid credentials',
        401,
      );
      factor(s.admin, b.code);
    }
    log(s, action, ip, s.admin.name, {
      method: action === 'setup' ? 'Setup key' : s.admin.secret ? 'Password + authenticator' : 'Password',
    });
    if (action === 'setup') fs.rmSync(path.join(dir, 'setup.json'), { force: true });
    authenticate(res);
    attempts.delete('admin:' + ip);
    return {};
  }
  check(session, 'Sign in again', 401);
  if (action === 'logout') {
    sessions.delete(key);
    setCookie(res, true, '', 0);
    log(s, action, ip, s.admin.name);
    return {};
  }
  const user = s.users.find((x) => x.id === b.id);
  const audit = { actor: s.admin.name };
  let result = {},
    subject = user?.name || '';
  switch (action) {
    case 'denialSettings':
      check(typeof b.audit === 'boolean');
      s.denials = { ...(s.denials || denials.defaults), response: denialMode(s, b.response), audit: b.audit };
      break;
    case 'previewDenial':
      return { html: denials.render(s.brand, denialTemplate(b), '192.0.2.10', 'CA',
        'Access is restricted for this network.') };
    case 'saveDenial':
    case 'deleteDenial': {
      const settings = s.denials || { ...denials.defaults, templates: [] };
      const list = settings.templates;
      const existing = list.find(t => t.id === b.id);
      check(!b.id || existing, 'Response template no longer exists');
      if (action === 'deleteDenial') {
        check(existing, 'Choose a response template');
        check(settings.response !== b.id && s.countryPolicy?.response !== b.id &&
          !network.list().some(r => r.response === b.id), 'Change the rules or default using this template first.');
        settings.templates = list.filter(t => t.id !== b.id);
        subject = existing.name;
      } else {
        const name = text(b.name, 60);
        check(name && !list.some(t => t !== existing && t.name.toLowerCase() === name.toLowerCase()),
          'Choose a unique template name');
        check(existing || list.length < 30, 'Use up to 30 templates');
        const template = { id: existing?.id || id(), name, ...denialTemplate(b) };
        if (existing) Object.assign(existing, template);
        else list.push(template);
        subject = name;
      }
      s.denials = settings;
      break;
    }
    case 'saveIcons':
      write('icons', validateIcons(b.icons));
      break;
    case 'defaultIcon':
      write('icons', {});
      break;
    // An edit with no duration keeps the original expiry, including for expired rules.
    case 'block': {
      const entries=[...new Set(text(b.entries,600000).replace(/#[^\n]*/g,'').split(/[\s,]+/).filter(Boolean))];
      const name=text(b.name), scope=text(b.scope,52);
      check(name && entries.length && entries.length<=20000,'Provide a reason and 1 to 20,000 addresses or CIDRs.');
      check(!scope || scope==='public'||(scope.startsWith('app:')&&valid(scope.slice(4))));
      const list=network.list();
      const existing=b.id ? list.find(r=>r.id===b.id) : null;
      check(!b.id || existing,'Rule no longer exists');
      const until=b.hours===undefined ? existing?.until ?? null :
        b.hours===0 ? null : now+num(b.hours,1,87600)*3600000;
      const others=list.filter(r=>r!==existing);
      check(others.length<200 && others.reduce((n,x)=>n+x.entries.length,0)+entries.length<=50000,'List capacity reached');
      try {permanentRules(entries);} catch {check(false,'Invalid IP or CIDR. No changes made.');}
      const rule={id:existing?.id ?? id(),name,scope,until,entries,override:b.override===true,monitor:b.monitor===true};
      if (!scope.startsWith('app:')) Object.assign(rule, ruleResponse(s, b, existing));
      network.save(existing ? list.map(r=>r===existing ? rule : r) : [...list,rule]);
      subject=name;
      break;
    }
    case 'removeBlock':
    case 'setOverride':
    case 'setEnforcement': {
      const list=network.list(),rule=list.find(r=>r.id===b.id);
      check(rule,'Rule not found');
      subject=rule.name;
      if(action==='setOverride'){
        check(typeof b.override==='boolean','Select an override state');
        rule.override=b.override;
        subject+=' · '+(rule.override?'Override on':'Override off');
      } else if(action==='setEnforcement'){
        check(typeof b.monitor==='boolean','Select an enforcement mode');
        rule.monitor=b.monitor;
        subject+=' · '+(rule.monitor?'Monitoring':'Enforced');
      }
      network.save(list.filter(r=>action!=='removeBlock'||r!==rule));
      break;
    }
    case 'diagnose':
      check(typeof b.app==='string' && (b.app==='*'||valid(b.app)), 'Enter a valid application ID');
      check(b.domainId ? typeof b.domainId==='string' && !b.ip :
        typeof b.ip==='string' && require('node:net').isIP(b.ip) && !b.ip.includes('%'),
        'Choose a saved domain or enter a valid IP address');
      return network.diagnose(b.ip,b.app,s,b.domainId);
    case 'geoConfig': {
      check(!geo.status().busy,'Update in progress');
      const old=read('geo-settings',{});
      const account=text(b.account,20),secret=text(b.secret,160)||old.secret;
      check(!b.automatic||(/^\d+$/.test(account)&&secret),'Enter a MaxMind account and key');
      write('geo-settings',{...old,account,secret,automatic:b.automatic===true});
      break;
    }
    case 'countryPolicy': {
      const countries=[...new Set(text(b.countries,1500).toUpperCase().split(/[\s,]+/).filter(Boolean))];
      check(['off','allow','deny'].includes(b.mode)&&countries.every(x=>/^[A-Z]{2}$/.test(x)),'Use two-letter country codes');
      check(b.mode==='off'||(countries.length&&geo.status().build),'Install a database and choose countries first');
      s.countryPolicy={countries,mode:b.mode,override:b.override===true,monitor:b.monitor===true,
        unknown:b.unknown===true,...ruleResponse(s,b,s.countryPolicy)};
      break;
    }
    case 'requestGate': {
      const prompt=text(b.prompt,120),answer=text(b.answer,80).toLowerCase();
      const saved=answer?seal(answer):s.requestGate?.answer;
      check(!b.enabled||(prompt&&saved),'Choose a prompt and answer');
      s.requestGate={enabled:b.enabled===true,prompt,answer:saved};
      break;
    }
    case 'reject':
      check(pending(s).some(r=>r.ref===b.id),'Request expired');
      s.requests=pending(s).filter(r=>r.ref!==b.id);
      subject=b.id;
      break;
    case 'pause':
      s.paused = true;
      break;
    case 'resume':
      s.paused = false;
      break;
    case 'preview':
      check(user, 'Unknown user');
      return {
        brand: s.brand,
        ready: true,
        ip: '192.0.2.10',
        account: {
          name: user.name,
          policy: user.policy,
          apps: launcher(s, user),
          expires:
            now +
            Math.min((user.hours || effective().settings.authorization_hours) * 3600000, lifetime(s, user)),
          rememberUntil: now + lifetime(s, user),
        },
      };
    case 'copyInvite': {
      const i = s.invites.find((x) => x.id === b.id && x.until > now);
      check(
        i && s.users.some((u) => u.id === i.uid && u.enabled),
        'Invitation expired, replaced or already used.',
        410,
      );
      check(i.recoverable, 'Older invitations must be replaced before copying.', 409);
      const t = invitationToken(i);
      check(hash(t) === i.digest, 'Invitation key changed. Replace the link.', 409);
      subject = s.users.find((u) => u.id === i.uid).name;
      result = { invitation: s.url + '/#invite=' + t };
      break;
    }
    case 'settings':
      settings(s, b);
      break;
    case 'credentials': {
      throttle('sensitive:' + ip);
      check(same(b.current, s.admin.password), 'Check current password', 403);
      factor(s.admin, b.code);
      const name = text(b.username, 48);
      check(name, 'Enter a username');
      if (name !== s.admin.name || b.password || (b.disable === true && s.admin.secret))
        s.admin.credentialRevision = token();
      s.admin.name = name;
      if (b.password) {
        s.admin.password = password(b.password);
        delete s.admin.passkeys;
      }
      if (b.disable === true) {
        delete s.admin.secret;
        delete s.admin.passkeyMfa;
        delete s.admin.last;
      }
      sessions.clear();
      authenticate(res);
      break;
    }
    case 'mfaStart': {
      throttle('sensitive:' + ip);
      check(!s.admin.secret && same(b.current, s.admin.password), 'Check current password', 403);
      session.pending = { secret: new OTP.Secret({ size: 20 }).base32, end: now + 5 * minute };
      return { qr: otp(session.pending.secret).toString() };
    }
    case 'passkeyMfa':
      check(s.admin.secret, 'Enable the authenticator first');
      check(['strict', 'verified'].includes(b.passkeyMfa), 'Choose a passkey sign-in policy');
      confirmAdmin(s, b, ip, key);
      s.admin.passkeyMfa = b.passkeyMfa;
      subject = requiresPasskeyCode(s.admin) ? 'Extra code required' : 'Device verification only';
      s.admin.credentialRevision = token();
      sessions.clear();
      authenticate(res);
      break;
    case 'mfaConfirm': {
      throttle('confirm:' + ip);
      check(!s.admin.secret && session.pending?.end > now, 'Restart enrollment');
      s.admin.secret = session.pending.secret;
      s.admin.passkeyMfa = b.passkeyMfa === 'verified' ? 'verified' : 'strict';
      factor(s.admin, b.code);
      s.admin.credentialRevision = token();
      sessions.clear();
      authenticate(res);
      break;
    }
    // Scope IDs also appear in Traefik routes. Renaming a tile must not rename its scope.
    case 'app': {
      const slug = text(b.slug, 48);
      check(valid(slug), 'Use letters, numbers, hyphens or underscores for the scope');
      check(!s.apps.some((a) => a.slug === slug && a.id !== b.id), 'Scope already exists');
      const old = s.apps.find((a) => a.id === b.id);
      check(!b.id || old?.slug === slug, 'Scope cannot change');
      const entry = {
        id: old?.id || id(),
        slug,
        name: text(b.name) || slug,
        url: link(b.url),
        icon: appIcon(b.icon),
        description: text(b.description, 140),
        order: num(b.order, 0, 999),
        enabled: b.enabled === true,
        newTab: b.newTab === true,
      };
      s.apps = s.apps.filter((x) => x.id !== entry.id).concat(entry);
      subject = slug;
      break;
    }
    case 'deleteApp': {
      const app = s.apps.find((x) => x.id === b.id);
      check(app, 'Unknown app');
      check(
        !s.users.some((u) => u.apps.includes(app.slug)) &&
          !read('config').users.some((k) => k.apps.includes(app.slug)) &&
          !s.domains?.some(d=>d.apps.includes(app.slug)),
        'Unassign this application first',
      );
      s.apps = s.apps.filter((a) => a.id !== b.id);
      subject = app.slug;
      break;
    }
    case 'user':
      subject = saveUser(s, b, user).name;
      break;
    case 'deleteUser':
      check(user);
      s.users = s.users.filter((x) => x.id !== b.id);
      s.devices = s.devices.filter((x) => x.uid !== b.id);
      s.invites = s.invites.filter((x) => x.uid !== b.id);
      break;
    case 'disconnect':
      check(user);
      audit.grantIp = user.grant?.ip;
      audit.device = s.devices.find(d => d.id === user.grant?.device)?.name;
      delete user.grant;
      break;
    case 'revokePasskey':
    case 'device': {
      const d = s.devices.find((x) => x.id === b.id);
      check(d && (action === 'device' || d.passkey));
      const owner = s.users.find(u => u.id === d.uid);
      subject = owner?.name || '';
      audit.device = d.name;
      if (owner?.grant?.device === d.id) audit.grantIp = owner.grant.ip;
      removeDevice(s, d);
      break;
    }
    // Approval creates an invitation. The requester still has to enroll a browser.
    case 'approveNew':
    case 'approve':
    case 'invite': {
      let account = user;
      let device = '';
      if (action !== 'invite') {
        const request = pending(s).find(r => r.ref === b.ref);
        check(b.verified === true && request, 'Verify identity and select a pending request');
        if (action === 'approveNew') {
          check(!b.id, 'Choose a new account');
          account = saveUser(s, {...b, email: request.email, enabled: true});
        }
        device = text(b.device ?? request.device ?? '').slice(0, 50);
        s.requests = pending(s).filter(r => r.ref !== request.ref);
        subject = request.ref + ' ' + account?.name;
      }
      check(account?.enabled, 'Enable this account first');
      const i = { uid: account.id, id: id(), until: now + day, recoverable: true, device };
      audit.until = i.until;
      const t = invitationToken(i);
      s.invites = s.invites.filter(x => x.uid !== account.id && x.until > now);
      s.invites.push({ ...i, digest: hash(t) });
      result = { invitation: s.url + '/#invite=' + t };
      break;
    }
    case 'cancel':
      s.invites = s.invites.filter((i) => i.id !== b.id);
      break;
    case 'dnsSettings':
      s.dns = domains.settings(b);
      for (const d of s.domains || []) {
        Object.assign(d,{records:{},revision:id(),next:0,checked:null});
      }
      break;
    case 'domain': {
      const d = domains.save(s,b);
      subject = d.host;
      result = {domainId:d.id};
      break;
    }
    case 'removeDomain': {
      const d = s.domains?.find(d=>d.id===b.id);
      check(d,'Unknown domain');
      subject = d.host;
      s.domains = s.domains.filter(d=>d.id!==b.id);
      break;
    }
    case 'deviceCommand': {
      const interval = typeof b.command === 'string' && /^interval-(0|1|4|6|12|24)$/.test(b.command);
      const changeDns = dnsCommand(b.command);
      const addWifi = b.command === 'wifi-add';
      check(addWifi || changeDns || interval || ['identify','restart','cancel'].includes(b.command), 'Unsupported device command');
      const config = read('config');
      const k = config.users.find(x => x.name === b.id);
      check(k, 'Unknown device');
      const cancellingEdit = b.command === 'cancel' && k.command?.action === 'settings';
      const grant = read('authorizations').find(g => g.digest === k.digest && (cancellingEdit || g.revision === k.revision));
      check(grant?.device, 'Wait for a device check-in');
      if (addWifi) {
        check(grant.device.profiles, 'Update the device firmware first');
        check(grant.device.profiles < 4, 'All four network slots are in use');
        check(wifiEnvelope(b.payload), 'Invalid encrypted network profile');
      }
      check(!changeDns || grant.device.dnsResult, 'Update the device firmware first');
      check(!interval || grant.device.hours !== undefined, 'Update the device firmware first');
      const pending = k.command && k.command.revision === k.revision &&
        k.command.until > now && k.command.id !== grant.sentId;
      if (b.command === 'cancel') {
        check(pending, 'No command pending');
        delete k.command;
      } else {
        check(!pending, 'Cancel the pending command first');
        check(domains.scopes(s,k).length, 'Device permissions suspended');
        k.command = {id:id(), action:b.command, revision:k.revision, until:Math.max(now, grant.nextAt || now) + 60 * minute};
        if (addWifi) k.command.payload = b.payload;
      }
      write('config', validate(config));
      subject = k.name;
      audit.method = changeDns ? 'Test DNS · ' + b.command.split(':')[1] : b.command;
      break;
    }
    case 'editDevice':
    case 'editKey': {
      const config = read('config');
      const k = config.users.find(k=>k.name===b.id);
      check(k,'Unknown key');
      const name = b.name === undefined ? k.name : text(b.name,48);
      check(valid(name) && !config.users.some(other => other !== k && other.name === name),
        'Choose a unique API key name using letters, numbers, hyphens or underscores');
      const grant = read('authorizations').find(g => g.digest === k.digest && g.revision === k.revision);
      const edit = action === 'editDevice';
      if (edit) {
        check(grant?.device, 'Refresh the device list before editing');
        const label = text(b.deviceName,64);
        check(label && !/[\x00-\x1f]/.test(label), 'Enter a device name');
        k.deviceName = label;
      } else if (name !== k.name && grant?.device && !k.deviceName) k.deviceName = k.name;
      const oldName = k.name;
      k.name = name;
      const access = domains.permission(s,b);
      const changed = access.uid !== (k.uid || '') || access.inherit !== !!k.inherit ||
        JSON.stringify([...access.apps].sort()) !== JSON.stringify([...k.apps].sort());
      if (b.payload !== undefined) {
        check(edit && grant?.device?.preview && settingsEnvelope(b.payload), 'Invalid encrypted settings');
        check(!k.command || k.command.revision !== k.revision || k.command.until <= now ||
          k.command.id === grant.sentId, 'Cancel the pending command first');
        check(domains.scopes(s,access).length, 'Device permissions suspended');
      }
      if (changed) {
        delete k.command;
        Object.assign(k, access, {revision:id()});
      }
      if (b.payload !== undefined) {
        k.command = {id:id(), action:'settings', payload:b.payload, revision:k.revision,
          until:Math.max(now, grant.nextAt || now) + 60 * minute};
      }
      write('config',validate(config));
      subject = k.name;
      audit.method = [oldName !== name && 'Renamed from ' + oldName, changed && 'Permissions updated',
        b.payload && 'Settings queued'].filter(Boolean).join(' · ') || 'Details saved';
      break;
    }
    case 'key': {
      const config = read('config'),
        name = text(b.name, 48);
      check(
        valid(name) && !config.users.some((k) => k.name === name),
        'Use a unique key name without spaces',
      );
      const t = token();
      config.users.push({ name, digest: hash(t), ...domains.permission(s,b) });
      write('config', validate(config));
      result = { token: t };
      subject = name;
      break;
    }
    case 'revokeAllow': {
      const entry = revokeAllow(s, b.id);
      subject = entry.kind + ' · ' + entry.name;
      audit.grantIp = entry.ip;
      break;
    }
    case 'revoke': {
      const c = read('config');
      c.users = c.users.filter((k) => k.name !== b.name);
      write('config', validate(c));
      subject = b.name;
      break;
    }
    // Saved values remain distinct from runtime environment overrides.
    case 'access': {
      const c = read('config');
      c.settings = b.settings;
      c.permanent_ips = text(b.ips, 8000)
        .split(/[\s,]+/)
        .filter(Boolean);
      try {
        validate(c);
      } catch {
        check(false, 'Check IP ranges and limits');
      }
      write('config', c);
      break;
    }
    default:
      check(false, 'Unknown action');
  }
  log(s, action, ip, subject, audit);
  return result;
}
// #endregion

// #region Administrator passkeys
/** Require the same fresh proof as an administrator password change. */
function confirmAdmin(s, b, ip, key) {
  check(sessions.get(key)?.end > Date.now(), 'Sign in again', 401);
  throttle('sensitive:' + ip);
  check(same(b.current, s.admin.password), 'Check current password', 403);
  factor(s.admin, b.code);
}

/** Invalidate pending credential changes and retire sessions after changing sign-in methods. */
function saveAdminPasskeys(s, event, ip, res, passkey) {
  s.admin.credentialRevision = token();
  log(s, event, ip, s.admin.name, { passkey });
  sessions.clear();
  authenticate(res);
  return {};
}

/**
 * SECURITY: Only the management listener can reach this flow. A verified assertion replaces
 * the password at sign-in. The server applies the current passkey policy after verifying the assertion.
 */
async function adminPasskeyAction(s, b, ip, key, res, host) {
  check(s.admin, 'Complete setup first', 403);
  const register = b.action === 'adminRegisterOptions' || b.action === 'adminRegisterPasskey';
  if (register || b.action === 'removeAdminPasskey')
    check(sessions.get(key)?.end > Date.now(), 'Sign in again', 401);
  const keys = s.admin.passkeys || [];
  if (b.action === 'removeAdminPasskey') {
    confirmAdmin(s, b, ip, key);
    const removed = keys.find(k => k.ref === b.id);
    check(removed, 'Unknown passkey');
    s.admin.passkeys = keys.filter(k => k.ref !== b.id);
    return saveAdminPasskeys(s, b.action, ip, res, removed.label);
  }

  if (b.action.endsWith('Options')) {
    throttle('admin-passkey:' + ip, 20, minute);
    let label;
    if (register) {
      label = text(b.label, 50);
      check(label && !keys.some(k => k.label === label), 'Choose a unique passkey name');
      confirmAdmin(s, b, ip, key);
      // Persist the accepted MFA step before opening the browser's authenticator prompt.
      log(s, b.action, ip, s.admin.name, { passkey: label });
    }
    const rpID = new URL(host).hostname;
    const ref = id();
    const options = register
      ? await webauthn.generateRegistrationOptions({
          rpID, rpName: 'Knocknock Administration', userID: Buffer.from(ref, 'hex'),
          userName: s.admin.name, attestationType: 'none',
          authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
          excludeCredentials: keys.map(k => ({ id: k.id })),
        })
      : await webauthn.generateAuthenticationOptions({ rpID, userVerification: 'required' });
    return rememberChallenge(adminChallenges, options, {
      register, key, ip, host, ref, label, revision: s.admin.credentialRevision,
    });
  }

  const pending = takeChallenge(adminChallenges, b, ip, key, host, register);
  const source = keys.find(k => k.id === b.credential?.id);
  if (!register) {
    throttle('admin:' + ip);
    throttle('admin-total', 30);
    check(source && b.credential.response?.userHandle === Buffer.from(source.ref, 'hex').toString('base64url'),
      'Invalid administrator passkey', 403);
  }
  const result = await verifyPasskey(b, host, register, source);
  // Re-read after the await so recovery, logout, revocation and MFA changes take effect.
  s = store();
  check(result.verified && pending.until > Date.now() && s.admin &&
    pending.revision === s.admin.credentialRevision && host === origin(process.env.ADMIN_ORIGIN),
    'Sign-in settings changed. Try again.', 403);
  const current = s.admin.passkeys || [];
  if (register) {
    check(sessions.get(key)?.end > Date.now(), 'Sign in again', 401);
    const { id, publicKey, counter } = result.registrationInfo.credential;
    check(!current.some(k => k.id === id), 'Passkey already registered', 403);
    s.admin.passkeys = current.concat({
      ref: pending.ref, label: pending.label, id, counter, created: Date.now(),
      publicKey: Buffer.from(publicKey).toString('base64url'),
    });
    return saveAdminPasskeys(s, b.action, ip, res, pending.label);
  }
  const credential = current.find(k => k.id === source.id && k.ref === source.ref);
  check(credential && credential.counter === source.counter, 'Passkey changed', 403);
  const extraCode = requiresPasskeyCode(s.admin);
  if (extraCode) factor(s.admin, b.code);
  credential.counter = result.authenticationInfo.newCounter;
  credential.last = Date.now();
  log(s, b.action, ip, s.admin.name, {
    passkey: credential.label, method: extraCode ? 'Passkey + authenticator' : 'Passkey',
  });
  authenticate(res);
  attempts.delete('admin:' + ip);
  return {};
}
// #endregion

// #region Public enrollment and requests
/** SECURITY: Only a live invited browser with the account PIN may manage its passkey. */
function enrolledBrowser(s, key) {
  const d = s.devices.find(x => x.digest === key);
  const u = d && s.users.find(x => x.enabled && live(s, d, x));
  check(u && u.policy !== 'invite', 'Invitation required', 403);
  return { d, u };
}

/** Manage recovery on the public listener. Only verified sign-in replaces a browser cookie. */
async function passkeyAction(s, b, ip, key, res, host) {
  check(!s.paused && s.admin, 'Unavailable', 403);
  throttle('passkey:' + ip, 30, minute);
  const rpID = new URL(host).hostname;
  const register = ['registerOptions', 'registerPasskey'].includes(b.action);
  if (b.action.endsWith('Options') || b.action === 'removePasskey') {
    let options, device;
    if (register || b.action === 'removePasskey') {
      const { d, u } = enrolledBrowser(s, key);
      throttle('pin:' + u.id);
      throttle('browser:' + ip, 20);
      check(same(pin(b.pin), u.pin), 'Incorrect PIN', 403);
      attempts.delete('pin:' + u.id);
      attempts.delete('browser:' + ip);
      if (!register) {
        check(d.passkey);
        delete d.passkey;
        log(s, b.action, ip, u.name, { device: d.name, method: 'Remembered browser + PIN' });
        return {};
      }
      check(!d.passkey, 'Already registered', 403);
      device = d.id;
      options = await webauthn.generateRegistrationOptions({
        rpID, rpName: s.brand.title, userID: Buffer.from(d.id, 'hex'),
        userName: u.name + ' · ' + d.name, attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
        excludeCredentials: s.devices.filter(x => x.uid === u.id && x.passkey)
          .map(x => ({ id: x.passkey.id })),
      });
    } else {
      options = await webauthn.generateAuthenticationOptions({ rpID, userVerification: 'required' });
    }
    return rememberChallenge(challenges, options, { register, device, key, ip, host });
  }

  return finishPasskey(s, b, ip, key, res, host, register);
}

/** Bound each listener's outstanding requests independently. */
function rememberChallenge(pool, options, context) {
  const now = Date.now();
  for (const [id, entry] of pool) if (entry.until <= now) pool.delete(id);
  check(pool.size < 2048, 'Try later', 429);
  pool.set(options.challenge, { ...context, until: now + 2 * minute });
  return options;
}

/** Consume before asynchronous verification so concurrent replies cannot reuse a challenge. */
function takeChallenge(pool, b, ip, key, host, register) {
  const pending = pool.get(b.challenge);
  check(pending && pending.until > Date.now() && pending.register === register &&
    pending.host === host && pending.key === key && pending.ip === ip, 'Invalid challenge', 403);
  pool.delete(b.challenge);
  return pending;
}

/** Verify against the listener's exact HTTPS origin and server-selected credential. */
async function verifyPasskey(b, host, register, passkey) {
  const expected = {
    response: b.credential, expectedChallenge: b.challenge, expectedOrigin: host,
    expectedRPID: new URL(host).hostname,
    requireUserVerification: true,
  };
  try {
    if (register) return await webauthn.verifyRegistrationResponse(expected);
    return await webauthn.verifyAuthenticationResponse({
      ...expected, credential: {
        id: passkey.id, counter: passkey.counter,
        publicKey: Buffer.from(passkey.publicKey, 'base64url'),
      },
    });
  } catch {
    check(false, 'Invalid credential', 403);
  }
}

/** Consume a challenge once, then commit verified credentials against fresh portal state. */
async function finishPasskey(s, b, ip, key, res, host, register) {
  const pending = takeChallenge(challenges, b, ip, key, host, register);
  const response = b.credential;
  const source = register ? enrolledBrowser(s, key).d :
    s.devices.find(x => x.passkey && x.passkey.id === response?.id);
  check(source, 'Invalid credential', 403);
  if (register) {
    check(pending.device === source.id && !source.passkey, 'Invalid device', 403);
  } else {
    const handle = Buffer.from(source.id, 'hex').toString('base64url');
    check(response.response?.userHandle === handle, 'Invalid credential', 403);
  }
  const result = await verifyPasskey(b, host, register, source.passkey);
  // SECURITY: Verification yields. Re-read policy and reject concurrent removal or rotation.
  s = store();
  const d = s.devices.find(x => x.id === source.id);
  const u = d && s.users.find(x => x.id === d.uid && x.enabled);
  check(result.verified && pending.until > Date.now() && !s.paused && u && u.policy !== 'invite' &&
    d.digest === source.digest && origin(process.env.PORTAL_ORIGIN || s.url) === host &&
    !network.decide(ip, 'public', s).blocked, 'Access denied', 403);
  const now = Date.now();
  if (register) {
    const { id, publicKey, counter } = result.registrationInfo.credential;
    check(live(s, d, u) && !d.passkey && !s.devices.some(x => x.passkey?.id === id),
      'Invalid registration', 403);
    d.passkey = { id, publicKey: Buffer.from(publicKey).toString('base64url'), counter, created: now };
    log(s, b.action, ip, u.name, { device: d.name, method: 'Remembered browser + PIN' });
    return {};
  }
  check(d.passkey?.id === source.passkey.id && d.passkey.counter === source.passkey.counter,
    'Credential changed', 403);
  check(s.devices.filter(x => x !== d && live(s, x, u)).length < s.daysMax,
    'Device limit reached', 403);
  // Replace this slot, invalidating the old cookie and its grant. Only knock grants access.
  const value = token();
  const previousIp = d.ip;
  if (u.grant?.device === d.id) delete u.grant;
  Object.assign(d, { digest: hash(value), created: now, until: now + lifetime(s, u), last: now, ip });
  d.passkey.counter = result.authenticationInfo.newCounter;
  d.passkey.last = now;
  log(s, b.action, ip, u.name, { device: d.name, method: 'Passkey', previousIp, until: d.until });
  setCookie(res, false, value, Math.ceil((d.until - now) / 1000));
  return {};
}

/** Process a request, enrollment or device action from the public portal. */
function publicAction(s, b, ip, key, res) {
  const now = Date.now();
  let d = s.devices.find((x) => x.digest === key);
  let u = d && s.users.find((x) => x.enabled && live(s, d, x));
  let t;
  if(b.action==='request'){
    check(!s.paused&&s.admin&&s.requestGate?.enabled,'Requests unavailable',403);
    throttle('request:'+ip,5);
    throttle('requests:global',60,minute);
    const ref=crypto.randomBytes(6).toString('hex').toUpperCase().replace(/(.{4})(.{4})/,'$1-$2-');
    if (b.website) return {ref};
    const email=mail(b.email).toLowerCase();
    check(email&&same(text(b.answer,80).toLowerCase(),s.requestGate.answer),'Check email and answer');
    const queue=pending(s);
    const previous=queue.find(q=>q.email===email);
    if(previous) {
      if(previous.ip===ip) return {ref:previous.ref};
      // A second network must not learn the original reference or replace its details.
      previous.related = [...(previous.related || []), {ip,ref}].slice(-5);
      write('portal',s);
      return {ref};
    }
    check(queue.length<200,'Queue full. Try later.',429);
    s.requests=[{ref,email,ip,device:text(b.device||''),message:text(b.message||'',240),at:now,until:now+day},...queue];
    write('portal',s);
    return {ref};
  }
  if (b.action === 'forget') {
    if (d) {
      removeDevice(s, d);
      log(s, 'forget', ip, u?.name, { device: d.name });
    }
    setCookie(res, false, '', 0);
    return {};
  }
  if (b.action === 'disconnect') {
    check(u && u.grant?.device === d.id, 'No active grant');
    const grantIp = u.grant.ip;
    delete u.grant;
    log(s, 'disconnect', ip, u.name, { device: d.name, grantIp });
    return {};
  }
  check(!s.paused, 'Access temporarily paused by the administrator.', 403);
  if (b.action === 'enroll') {
    throttle('invite:' + ip, 12);
    const invite = s.invites.find((i) => i.digest === hash(text(b.invite, 64)) && i.until > now);
    u = invite && s.users.find((x) => x.id === invite.uid && x.enabled);
    check(u, 'This link has expired or was used.', 403);
    throttle('pin:' + u.id);
    if (u.pin) check(same(pin(b.pin), u.pin), 'Incorrect PIN', 403);
    else u.pin = seal(pin(b.pin));
    s.invites = s.invites.filter((i) => i.uid !== u.id);
    if (d) removeDevice(s, d);
    // Expired cookies cannot authorize requests. Their passkeys can still restore a slot.
    s.devices = s.devices.filter((x) => x.until > now || x.passkey);
    check(
      s.devices.filter((x) => live(s, x, u)).length < s.daysMax,
      'Device limit reached. Contact your administrator.',
    );
    t = token();
    const duration = (u.hours || effective().settings.authorization_hours) * 3600000;
    d = {
      id: id(),
      uid: u.id,
      name: text(b.name || 'Browser', 50) || 'Browser',
      digest: hash(t),
      created: now,
      until: now + (u.policy === 'invite' ? duration : lifetime(s, u)),
    };
    s.devices.push(d);
  } else {
    check(b.action === 'knock' && u && u.policy !== 'invite', 'Use a new invitation', 403);
    throttle('device:' + d.id, 10, minute);
    if (u.policy === 'pin') {
      throttle('pin:' + u.id);
      throttle('browser:' + ip, 20);
      check(same(pin(b.pin), u.pin), 'Incorrect PIN', 403);
      attempts.delete('browser:' + ip);
    }
  }
  attempts.delete('pin:' + u.id);
  const previousIp = u.grant?.until > now ? u.grant.ip : undefined;
  d.last = now;
  d.ip = ip;
  // A grant cannot outlive either the device or its current lifetime limit.
  u.grant = {
    ip,
    device: d.id,
    until: Math.min(
      now + (u.hours || effective().settings.authorization_hours) * 3600000,
      d.until,
      d.created + lifetime(s, u),
    ),
  };
  log(s, b.action, ip, u.name, {
    device: d.name, grantIp: ip, previousIp, until: u.grant.until,
    method: t ? 'New browser · Invitation + PIN' :
      u.policy === 'pin' ? 'Remembered browser + PIN' : 'Remembered browser · One tap',
  });
  if (t) setCookie(res, false, t, Math.ceil((d.until - now) / 1000));
  return {};
}
// #endregion

// #region HTTP dispatch
/** Only authenticated administrators can query or change retention. Date bounds are epoch ms. */
function auditAction(s, b, ip, key) {
  if (b.action === 'clearAudit') {
    check(b.confirm === 'CLEAR', 'Type CLEAR to confirm');
    confirmAdmin(s, b, ip, key);
    write('portal', s);
    history.clear(ip, s.admin.name);
    return {};
  }
  if (b.action === 'auditSettings') {
    check(typeof b.failures === 'boolean' && typeof b.renewals === 'boolean');
    history.configure({
      limit: num(b.limit, 100, 50000), days: num(b.days, 1, 3650),
      pageSize: num(b.pageSize, 10, 200), failures: b.failures, renewals: b.renewals,
      debugRenewals: b.renewals && b.debugRenewals === true,
    }, ip, s.admin.name);
    return {};
  }
  const bound = value => value == null ? null : num(value, 0, 8640000000000000);
  const from = bound(b.from), to = bound(b.to);
  check(from === null || to === null || from < to, 'Check the date range');
  check(['', 'success', 'failed'].includes(b.outcome ?? ''));
  return history.query({
    search: text(b.search ?? '', 128), event: text(b.event ?? '', 80),
    outcome: b.outcome || '', from, to, page: num(b.page ?? 1, 1, 50000),
  }, b.action === 'auditExport');
}

/** Serialize an already filtered response as JSON. */
function reply(res, value) {
  res.setHeader('Content-Type', 'application/json');
  res.end(JSON.stringify(value));
}
/**
 * Handle a portal request and end its response.
 * @param {import('node:http').IncomingMessage} req
 * @param {import('node:http').ServerResponse} res
 * @param {boolean} admin - Derived from the listening port, never from submitted JSON.
 * @param {string} ip - Verified client IP, empty on trust failure.
 * @param {string} [proxy] - Proxy hostname used for the peer check in app.js.
 * @returns {Promise<void>} Resolves after dispatch or an error response.
 */
async function handle(req, res, admin, ip, proxy) {
  let signIn;
  try {
    res.setHeader('Cache-Control', 'no-store');
    securityHeaders(res);
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
    );
    const portal = admin ? null : store();
    const stealth = portal?.denials?.response === 'stealth';
    if (!ip && stealth) return denials.notFound(res);
    check(
      ip && (!admin || (onLAN(ip) && permanentRules(managementRanges()).matches(ip))),
      'Forbidden',
      403,
    );
    // SECURITY: The management range check and HTTPS origin check must both pass.
    const host = 'https://' + req.headers.host;
    const expected = admin ? process.env.ADMIN_ORIGIN : process.env.PORTAL_ORIGIN || portal.url;
    const trustedOrigin = expected && host === origin(expected) && req.headers['x-forwarded-proto'] === 'https';
    if (!trustedOrigin && stealth) return denials.notFound(res);
    check(trustedOrigin, 'Check portal HTTPS origin', 403);
    if (portal) {
      const decision = network.decide(ip, 'public', portal);
      if (decision.blocked) return denials.respond(req, res, portal, ip, decision);
    }
    if (admin && req.method === 'GET' && req.url.startsWith('/firmware/')) {
      const cookie = (req.headers.cookie || '').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName(true)+'='));
      check(sessions.get(hash(cookie?.split('=')[1] || ''))?.end > Date.now(), 'Sign in again', 401);
      const assets = {
        '/firmware/installer.mjs':['../public/js/firmware.mjs','text/javascript'],
        '/firmware/esptool.mjs':[require.resolve('@espressif/esptool-js/bundle.js'),'text/javascript'],
        '/firmware/manifest.json':['../firmware/dist/manifest.json','application/json'],
        '/firmware/factory.bin':['../firmware/dist/factory.bin','application/octet-stream'],
        '/firmware/update.bin':['../firmware/dist/update.bin','application/octet-stream'],
      };
      check(Object.hasOwn(assets,req.url),'Unknown firmware file',404);
      const [asset,type] = assets[req.url];
      const filename = path.resolve(__dirname,asset);
      check(fs.existsSync(filename),'Firmware unavailable in this build',404);
      res.setHeader('Content-Type',type);
      return res.end(fs.readFileSync(filename));
    }
    if (req.method === 'GET' && webAsset(req.url, res, (portal || store()).brand)) return;
    const symbol = /^\/fluent\/([a-z0-9_]+)\.svg$/.exec(req.url);
    if (req.method === 'GET' && symbol && fluent.has(symbol[1])) {
      res.setHeader('Content-Type', 'image/svg+xml');
      res.setHeader('Cache-Control', 'private, max-age=86400');
      return res.end(fs.readFileSync(path.join(iconDir, symbol[1] + '_24_regular.svg')));
    }
    const file = files[req.url];
    if (req.method === 'GET' && Object.hasOwn(files, req.url)) {
      res.setHeader('Content-Type', file[1]);
      return res.end(fs.readFileSync(path.join(__dirname, file[0])));
    }
    if(admin && req.url==='/country' && req.method==='POST'){
      const cookie=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookieName(true)+'='));
      check(sessions.get(hash(cookie?.split('=')[1]||''))?.end>Date.now() &&
        req.headers.origin===host && req.headers['x-knock-ui']==='1','Sign in again',401);
      const parts=[];let size=0;
      for await(const c of req){size+=c.length;check(size<=16000000,'File too large',413);parts.push(c);}
      check(!geo.status().busy,'Update in progress');
      try{await geo.install(Buffer.concat(parts));}catch{check(false,'Choose a valid GeoLite2 Country CSV ZIP file');}
      log(store(),'geoUpload',ip);
      return reply(res,{});
    }
    if (stealth && (req.url !== '/portal' || req.method !== 'POST')) return denials.notFound(res);
    check(req.url === '/portal' && req.method === 'POST', 'Not found', 404);
    check(
      req.headers.origin === host &&
        req.headers['content-type'] === 'application/json' &&
        req.headers['x-knock-ui'] === '1',
      'Forbidden',
      403,
    );
    const chunks = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      check(n <= (admin ? 2100000 : 16384), 'Request too large', 413);
      chunks.push(c);
    }
    let b;
    try {
      b = JSON.parse(Buffer.concat(chunks));
    } catch {
      check(false, 'Invalid request');
    }
    check(b && typeof b.action === 'string');
    if (!admin && !['registerPasskey', 'signInPasskey'].includes(b.action))
      check(n <= 3000, 'Request too large', 413);
    const cookie = (req.headers.cookie || '')
      .split(';')
      .map((x) => x.trim())
      .find((x) => x.startsWith(cookieName(admin) + '='));
    const key = hash(cookie?.split('=')[1] || '');
    const session = sessions.get(key);
    const auth = session?.end > Date.now() ? session : null;
    const s = store();
    // Record only the operation and trusted IP on denial. Submitted names can contain secrets.
    if ((admin ? ['login', 'adminSignInPasskey'] : ['enroll', 'knock', 'signInPasskey']).includes(b.action))
      signIn = b.action;
    if (admin && ['auditPage', 'auditExport', 'auditSettings', 'clearAudit'].includes(b.action)) {
      check(auth, 'Sign in again', 401);
      return reply(res, auditAction(s, b, ip, key));
    }
    if (b.action === 'state') {
      if (!admin) {
        const info = publicInfo(s, key, ip);
        // Only an unexpired invitation holder receives its suggested device name.
        if (!s.paused && typeof b.invite === 'string' && /^[a-f0-9]{64}$/.test(b.invite)) {
          const digest = hash(b.invite);
          info.deviceHint = s.invites.find(i => i.digest === digest && i.until > Date.now())?.device;
        }
        return reply(res, info);
      }
      return reply(res, {
        admin: true,
        setup: !s.admin,
        hasAdminPasskeys: !!s.admin?.passkeys?.length,
        requiresAdminCode: !!s.admin?.secret,
        requiresPasskeyCode: requiresPasskeyCode(s.admin),
        pageTitle: s.brand.pageTitle,
        brand: auth ? undefined : {
          title: s.brand.title, pageTitle: s.brand.pageTitle, theme: s.brand.theme,
          accent: s.brand.accent, palettes: s.brand.palettes,
        },
        origin: process.env.PORTAL_ORIGIN || '',
        data: auth ? adminInfo(s, managementHealth(req, ip, proxy)) : null,
      });
    }
    if (admin && ['adminRegisterOptions', 'adminSignInOptions', 'adminRegisterPasskey',
      'adminSignInPasskey', 'removeAdminPasskey'].includes(b.action))
      return reply(res, await adminPasskeyAction(s, b, ip, key, res, host));
    if (!admin && ['registerOptions', 'signInOptions', 'registerPasskey', 'signInPasskey',
      'removePasskey'].includes(b.action))
      return reply(res, await passkeyAction(s, b, ip, key, res, host));
    if (!admin) return reply(res, publicAction(s, b, ip, key, res));
    if (['resolveDomain','resolveAll','dnsHistory'].includes(b.action)) {
      check(auth,'Sign in again',401);
      if (b.action==='dnsHistory')
        return reply(res,{history:domains.recent(s.dns || domains.defaults).filter(h=>!b.id||h.id===b.id)});
      if (b.action==='resolveAll') await domains.refreshAll(true);
      else await domains.refresh(b.id,true);
      return reply(res,{});
    }
    if(b.action==='geoUpdate'){
      check(auth,'Sign in again',401);
      try{await geo.update(true);}catch{check(false,'Update failed. Check credentials, connectivity or pending updates.');}
      log(store(),'geoUpdate',ip);
      return reply(res,{});
    }
    if (b.action === 'deviceQr') {
      check(auth, 'Sign in again', 401);
      // Only encrypted bytes reach this renderer. Keep each QR small enough for phone cameras.
      check(typeof b.payload === 'string' && /^[A-Za-z0-9_-]{160,8000}$/.test(b.payload));
      const parts = b.payload.match(/.{1,1100}/g);
      const images = [];
      for (const [index, part] of parts.entries()) {
        const link = 'http://knock.lan/pair#v1.' + (index + 1) + '.' + parts.length + '.' + part;
        images.push(await QR.toDataURL(link, { scale: 5, margin: 4 }));
      }
      return reply(res, { images });
    }
    if (b.action === 'iconCatalog') {
      check(auth, 'Sign in again', 401);
      return reply(res, { names: [...fluent].sort() });
    }
    if (b.action === 'checkUpdates') {
      check(auth, 'Sign in again', 401);
      return reply(res, await updates.check(b.force === true));
    }
    // Only authenticated requests or the explicit account bootstrap paths may change admin state.
    const result = adminAction(s, b, ip, auth, key, res);
    if (result.domainId) await domains.refresh(result.domainId,true);
    if (b.action==='dnsSettings') await domains.refreshAll(true);
    if (result.qr) result.qr = await QR.toDataURL(result.qr);
    return reply(res, result);
  } catch (e) {
    if (signIn && [400, 401, 403].includes(e.status)) history.record(signIn + 'Failed', ip);
    if (!e.status) console.error('Portal request failed', e.code || 'internal error');
    if (e.status === 401 || e.status === 403) {
      // Do not put user supplied data, secrets or request URLs in the container log.
      console.warn(new Date().toISOString(), admin ? 'admin' : 'portal', 'denied', ip || 'untrusted');
    }
    res.statusCode = e.status || 500;
    const publicMessages = {400:'Check the details and try again.',403:'Access denied.',404:'Not found.',
      410:'Request expired.',413:'Request too large.',429:'Too many attempts. Try again later.'};
    const error = admin && e.status ? e.message : publicMessages[res.statusCode] || 'Unable to complete request.';
    reply(res, { error });
  }
}
module.exports = { issueRecovery, securityHeaders, init, handle, allowed, hasGrant, store, log };

// #endregion
