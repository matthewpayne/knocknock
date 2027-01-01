// SPDX-License-Identifier: MIT
/**
 * @file Knocknock HTTP listeners, CLI and IP authorization engine.
 * Ports 9000, 9001 and 9002 share storage. The listener determines which
 * operations are reachable. See docs/ARCHITECTURE.md.
 */

/**
 * @typedef {Object} Config
 * @property {1} version
 * @property {{authorization_hours:number,max_failed_attempts:number,lockout_minutes:number}} settings
 * @property {string[]} permanent_ips
 * @property {Array<{name:string, digest:string, apps:string[]}>} users - Automation keys.
 */
'use strict';
const dnsCommand = require('./device-dns');
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const {randomBytes, createHash} = require('node:crypto');
const {isIP, BlockList} = require('node:net');
const dns = require('node:dns').promises;
const dir = process.env.DATA_DIR || '/data';
/**
 * Index random bearer values by digest. Human-entered secrets use seal() in portal.js.
 * @param {string} s
 * @returns {string} SHA-256 hex.
 */
const hash = s => createHash('sha256').update(s).digest('hex');
/**
 * Check the shared format for key names and application scope IDs.
 * @param {string} s
 * @returns {boolean}
 */
const valid = s => /^[a-zA-Z0-9_-]{1,48}$/.test(s || '');
const dnsGrants = require('./domains');

// #region Private JSON storage
/**
 * Load a private JSON document. Only an absent file permits a fallback.
 * @param {string} file - Internal basename without extension.
 * @param {*} [fallback]
 * @returns {*} Parsed data or fallback.
 * @throws {Error} On invalid JSON or another read error.
 */
function read(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(dir,file+'.json'),'utf8')); }
  catch(e) { if(e.code==='ENOENT') return fallback; throw e; }
}
/**
 * Flush a sibling file before replacing the destination. Concurrent writes do not merge.
 * @param {string} file - Internal basename without extension.
 * @param {*} data - Serializable snapshot.
 * @returns {void}
 */
function write(file,data) {
  const dest = path.join(dir,file+'.json'), tmp=dest+'.'+randomBytes(8).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx',flush:true});
  fs.renameSync(tmp,dest);
}
const defaults = {authorization_hours:24, max_failed_attempts:6, lockout_minutes:15};
const ranges = {authorization_hours:720, max_failed_attempts:100, lockout_minutes:1440};
// #endregion

// #region Address rules and configuration
// Separate address families so IPv4-mapped IPv6 cannot match an IPv4 rule.
let cachedRules;
/**
 * Compile a membership test and reuse the most recent set of entries.
 * @param {string[]} entries - IPv4 and IPv6 literals or CIDRs.
 * @returns {{key:string, matches:(ip:string)=>boolean}}
 * @throws {Error} On an invalid entry.
 */
function permanentRules(entries) {
  const key=JSON.stringify(entries);
  if(cachedRules && cachedRules.key===key) return cachedRules;
  const lists={4:new BlockList(),6:new BlockList()};
  for(const [i,entry] of entries.entries()) {
    const parts=typeof entry==='string' ? entry.split('/') : [];
    const [address,prefix]=parts;
    const family=isIP(address);
    const bits=family===4 ? 32 : 128;
    if(!family || address.includes('%') || parts.length>2 ||
       (prefix!==undefined && (!/^(0|[1-9][0-9]{0,2})$/.test(prefix) || Number(prefix)>bits)))
      throw Error('Invalid permanent_ips entry at index '+i+' (expected IP or CIDR)');
    const type=family===4 ? 'ipv4' : 'ipv6';
    if(prefix===undefined) lists[family].addAddress(address,type);
    else lists[family].addSubnet(address,Number(prefix),type);
  }
  cachedRules={key, matches(ip) {
    const family=isIP(ip);
    return !!family && !ip.includes('%') && lists[family].check(ip,family===4?'ipv4':'ipv6');
  }};
  return cachedRules;
}
/**
 * Check the version, automation keys, address rules and numeric bounds.
 * @param {object} config
 * @returns {Config} The validated input.
 * @throws {Error} On an unsupported or invalid configuration.
 */
function validate(config) {
  if(config?.version!==1 || !Array.isArray(config.users) ||
    !config.users.every(k=>typeof k?.name==='string' && valid(k.name) && /^[a-f0-9]{64}$/.test(k.digest) &&
      Array.isArray(k.apps) && k.apps.every(valid)) ||
    !Array.isArray(config.permanent_ips))
    throw Error('Invalid config.json or unsupported version');
  permanentRules(config.permanent_ips);
  if(!config.settings || Object.keys(config.settings).some(k=>!Object.hasOwn(defaults,k)))
    throw Error('Missing or unsupported settings in config.json');
  for(const key of Object.keys(defaults)) {
    const n=config.settings[key];
    if(!Number.isInteger(n)||n<1||n>ranges[key]) throw Error('Invalid '+key);
  }
  return config;
}
/**
 * Create missing storage and back up a legacy key array before migration.
 * @returns {void}
 * @throws {Error} If the existing data or directory is unusable.
 */
function initialize() {
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const old=read('config',undefined);
  const grants=read('authorizations',[]);
  if(!Array.isArray(grants)) throw Error('Invalid authorizations.json');
  if(old===undefined || Array.isArray(old)) {
    const config=validate({version:1,settings:{...defaults},permanent_ips:[],users:old||[]});
    if(old!==undefined) {
      fs.copyFileSync(path.join(dir,'config.json'),path.join(dir,'config.pre-v1.json'),fs.constants.COPYFILE_EXCL);
      console.error('Backed up legacy config as config.pre-v1.json');
    }
    write('config',config);
  } else validate(old);
  if(!fs.existsSync(path.join(dir,'authorizations.json'))) write('authorizations',[]);
  fs.accessSync(dir,fs.constants.W_OK);
}
/**
 * Apply environment overrides to a fresh copy, then validate the result.
 * @returns {Config} Runtime values without changing saved settings.
 */
function effective() {
  const c=validate(read('config'));
  for(const key of Object.keys(defaults)) {
    const value=process.env[key.toUpperCase()];
    if(value!==undefined) c.settings[key]=Number(value);
  }
  if(process.env.PERMANENT_IPS!==undefined)
    c.permanent_ips=process.env.PERMANENT_IPS.split(',').map(s=>s.trim()).filter(Boolean);
  return validate(c);
}
// #endregion

// #region Automation key commands
/**
 * List, issue or revoke automation keys. Only issuance prints a new bearer secret.
 * @param {string} op - CLI operation.
 * @param {string} name - Key name, unused for list.
 * @param {string[]} apps - Scopes for issuance.
 * @returns {void}
 */
function manage(op,name,apps) {
  const config=validate(read('config'));
  const list=config.users;
  if(op==='list') {
    const grants=read('authorizations',[]);
    for(const k of list) {
      const apps=dnsGrants.scopes(read('portal',{}),k);
      const g=apps.length && grants.find(g=>g.digest===k.digest&&g.revision===k.revision&&g.until>Date.now());
      console.log(k.name,apps.join(','),g?g.ip+' until '+new Date(g.until).toISOString():'inactive');
    }
    return;
  }
  if(!valid(name)) throw Error('Use a name containing letters, digits, underscores or hyphens');
  const rest=list.filter(k=>k.name!==name);
  if(op==='revoke'&&rest.length<list.length) return write('config',{...config,users:rest});
  if(op!=='issue'||rest.length!==list.length||!apps.length||!apps.every(valid)) throw Error('Use issue NAME APP [APP ...] with a new name, list, or revoke NAME');
  const token=randomBytes(32).toString('hex');
  write('config',{...config,users:[...rest,{name,apps,digest:hash(token)}]});
  console.log(token);
}
// #endregion

// #region Renewal and ForwardAuth
// Only canonical, bounded ciphertext is eligible for the Wi-Fi response header.
function wifiEnvelope(value) {
  if (typeof value !== 'string' || value.length < 80 || value.length > 196) return false;
  const blob = Buffer.from(value,'base64');
  return blob.length >= 58 && blob.length <= 145 && blob.toString('base64') === value;
}

function settingsEnvelope(value, max = 7600) {
  return typeof value === 'string' && value.length >= 80 && value.length <= max &&
    Buffer.from(value,'base64').toString('base64') === value;
}

// Treat telemetry as untrusted metadata. It never provides credentials or permissions.
function companionInfo(value, wifiStatus) {
  if (typeof value !== 'string' || value.length > 128) return;
  const fields = /^c3-v1;(\d{1,3}\.\d{1,3}\.\d{1,3});(\d{1,10});(-?\d{1,3});([1-4]);(auto|custom|google|cloudflare);(off|google|cloudflare);(plain|hardware);([a-f0-9]{16})(?:;(0|1|4|6|12|24)(?:;(ready|trial|saved|rollback)(?:;([1-4]);(ready|added|duplicate|invalid|failed|full))?)?)?$/.exec(value);
  if (!fields || +fields[3] < -127 || +fields[3] > 0) return;
  const [, firmware, uptime, signal, profile, dns, fallback, storage, boot, hours, dnsResult] = fields;
  // Accept the original 0.6.0 inline extension as well as the separate header.
  const wifi = typeof wifiStatus === 'string' && dnsResult &&
    /^([1-4]);(ready|added|duplicate|invalid|failed|full)$/.exec(wifiStatus);
  const profiles = fields[11] ?? wifi?.[1], wifiResult = fields[12] ?? wifi?.[2];
  if (profiles && +profile > +profiles) return;
  return { firmware, uptime:+uptime, signal:+signal, profile:+profile, dns, fallback, storage, boot, dnsResult, ...(profiles ? {profiles:+profiles, wifiResult} : {}), ...(hours === undefined ? {} : {hours:+hours}) };
}

function describeRenewal(previous, now, ip, device) {
  const events = [];
  const previousAt = previous?.seenAt;
  const gapMs = previousAt === undefined ? undefined : now - previousAt;
  if (device?.editStatus && device.editStatus !== 'ready') events.push('Device settings · ' + device.editStatus);
  if (device?.wifiResult && device.wifiResult !== 'ready') events.push('Wi-Fi profile · ' + device.wifiResult);
  if (device?.dnsResult === 'saved') events.push('DNS settings saved');
  if (device?.dnsResult === 'rollback') events.push('DNS test failed · previous settings retained');
  if (!previous) events.push('First authorization');
  else {
    if (previous.ip !== ip) events.push('IP address changed');
    if (previous.until <= now) events.push('Access restored after expiry');
    else if (device && now >= (previous.nextAt ?? previousAt + 300000) + 600000) events.push('Check-ins resumed');
    if (device && !previous.device) events.push('First device check-in');
    if (device && previous.device && device.hours !== previous.device.hours && device.hours !== undefined)
      events.push(device.hours ? 'Deep sleep every ' + device.hours + 'h' : 'Always connected');
    if (device && previous.device && device.boot !== previous.device.boot) events.push('Device restarted');
    if (device && previous.device && device.firmware !== previous.device.firmware) events.push('Firmware changed');
  }
  return {
    routine: !events.length, method: events.join(' · ') || 'Routine renewal',
    device: device && 'ESP32-C3 ' + device.firmware,
    grantIp: ip, previousIp: previous?.ip, previousAt, gapMs,
  };
}

/**
 * Build a request router with process-local API grants and failure counters.
 * @param {() => number} [clock] - Epoch milliseconds, injectable for tests.
 * @param {Function} [portalAllowed] - Checks a browser grant for the IP and scope.
 * @param {Function} [portalState] - Reads the current portal snapshot.
 * @param {Function} [audit] - Records API outcomes without bearer material.
 * @returns {Function} Accepts listener flag, method, URL, headers and IP.
 *   Returns an array containing the HTTP status and optional response body.
 */
function engine(clock=Date.now,portalAllowed=()=>false,portalState=()=>({}),audit) {
  initialize(); effective();
  let grants=read('authorizations',[]);
  if(!Array.isArray(grants)) throw Error('Invalid authorizations');
  const failures=new Map();
  return function route(verify,method,url,headers,ip) {
    const now=clock();
    const match=/^\/verify\/([a-zA-Z0-9_-]{1,48})$/.exec(url);
    if(!isIP(ip)) return [403];
    const state=portalState();
    // Pause overrides every path, including permanent addresses and automation keys.
    if(state.paused) return [403];
    const config=effective(), {users,settings}=config;
    const scope=verify&&match?'app:'+match[1]:'public';
    const decision=require('./network').decide(ip,scope,state,now,config);
    if(decision.blocked)return [403];
    // Check the current key list so revoking a key also disables an unexpired grant.
    if(verify) {
      if(!match||method!=='GET') return [403];
      const active=decision.permanent || decision.domains.some(d=>d.mode!=='monitor') ||
        users.some(k=>dnsGrants.scopes(state,k).includes(match[1])&&grants.some(g=>
          g.digest===k.digest && g.revision===k.revision && g.ip===ip &&
          Number.isSafeInteger(g.until)&&g.until>now&&g.until<=now+720*3600000));
      return [active||portalAllowed(ip,match[1],state)?204:403];
    }
    if(method!=='POST'||url!=='/api/v1/knock') return [404];
    let f=failures.get(ip);
    if(!f||f.end<=now) f={end:now+settings.lockout_minutes*60000,count:0};
    if(f.count>=settings.max_failed_attempts) return [429];
    const token=/^Bearer ([a-f0-9]{64})$/i.exec(headers.authorization||'');
    const k=token&&users.find(k=>k.digest===hash(token[1]));
    const apps=k && dnsGrants.scopes(state,k);
    if(!apps?.length) {
      if(failures.size>=4096) failures.delete(failures.keys().next().value);
      f.count++; failures.set(ip,f);
      audit?.('apiRenewFailed', ip);
      return [401];
    }
    // A candidate configuration must authenticate without moving the current
    // grant, consuming another command or replacing the last working snapshot.
    const edit = headers['x-knock-settings'];
    if (edit === 'trial') return [200,{verified:true}];
    const until=now+settings.authorization_hours*3600000;
    // A renewal moves one key to a new IP. Other keys retain independent grants.
    const previous = grants.find(g => g.digest === k.digest && g.revision === k.revision);
    const device = companionInfo(headers['x-knock-device'], headers['x-knock-wifi-status']);
    if (device?.profiles && typeof edit === 'string' && edit.length <= 1040) {
      const [status, preview, ...extra] = edit.split(';');
      if (!extra.length && ['ready','saved','invalid','rollback'].includes(status) && settingsEnvelope(preview,1024)) {
        device.preview = preview;
        device.editStatus = status;
      }
    }
    const details = describeRenewal(previous, now, ip, device);
    // Keep a recent observation after expiry. ForwardAuth still checks until.
    const currentKeys = new Set(users.map(user => user.digest));
    const next = grants.filter(g => g.digest !== k.digest && currentKeys.has(g.digest) &&
      (g.until > now || g.seenAt > now - 30 * 86400000));
    const grant = {digest:k.digest, ip, until, revision:k.revision, seenAt:now, device};
    const command = device && k.command;
    const response = {expires:new Date(until).toISOString(), applications:apps};
    if (previous?.sentId) {
      grant.sentId = previous.sentId;
      grant.sentAt = previous.sentAt;
      if (previous.sentId === command?.id && command.action === 'settings') {
        grant.editOutcome = device.editStatus && device.editStatus !== 'ready' ? device.editStatus : previous.editOutcome;
      }
      if (previous.sentId === command?.id && command.action === 'wifi-add') {
        grant.wifiOutcome = device.wifiResult && device.wifiResult !== 'ready' ? device.wifiResult : previous.wifiOutcome;
      }
      if (previous.sentId === command?.id && dnsCommand(command.action)) {
        grant.dnsOutcome = device.dnsResult === 'ready' ? previous.dnsOutcome : device.dnsResult;
      }
    }
    if (command && device.dnsResult !== 'trial' && command.until > now && command.revision === k.revision &&
        previous?.sentId !== command.id && (['identify','restart'].includes(command.action) ||
          (command.action === 'settings' && device.preview && settingsEnvelope(command.payload)) ||
          (command.action === 'wifi-add' && device.profiles < 4 && wifiEnvelope(command.payload)) ||
          (device.dnsResult && dnsCommand(command.action)) ||
          (device.hours !== undefined && /^interval-(0|1|4|6|12|24)$/.test(command.action)))) {
      // Mark delivery before sending. Lost responses must never cause repeated restarts.
      response.command = command.action;
      if (command.action === 'settings') response.settingsPayload = command.payload;
      if (command.action === 'wifi-add') response.wifiPayload = command.payload;
      grant.sentAt = now;
      grant.sentId = command.id;
    }
    if (device?.hours !== undefined) {
      const hours = response.command?.startsWith('interval-') ? Number(response.command.slice(9)) : device.hours;
      // Leave time for a retry without extending the authorization.
      response.wakeSeconds = hours ? Math.min(hours * 3600, settings.authorization_hours * 3600 - 1200) : 300;
      grant.nextAt = now + (['settings','wifi-add'].includes(response.command) || dnsCommand(response.command) || device.dnsResult === 'trial' ? 300 : response.wakeSeconds) * 1000;
    }
    next.push(grant);
    write('authorizations',next); grants=next;
    audit?.('apiRenew', ip, k.name, { ...details, until });
    if (response.command) audit?.('commandSent', ip, k.name, {method:dnsCommand(response.command) ? 'Test DNS · ' + response.command.split(':')[1] : response.command});
    if (!details.routine) console.log(new Date(now).toISOString(), details.method, k.name);
    return [200,response];
  };
}
// #endregion

// #region Trusted proxy and HTTP listeners
/**
 * Accept the final forwarded address only from a trusted direct Traefik peer.
 * @param {string} peer - Observed TCP peer.
 * @param {string[]} allowed - Addresses resolved for the proxy.
 * @param {string} xff - X-Forwarded-For value.
 * @returns {string} Valid client IP or an empty string on failure.
 */
function client(peer,allowed,xff) {
  // SECURITY: Ignore the entire forwarded chain when the socket peer is untrusted.
  if(!allowed.includes(peer)||typeof xff!=='string') return '';
  const ip=xff.split(',').at(-1).trim();
  return isIP(ip)?ip:'';
}
/** Send an authorization decision and keep device commands out of JSON. */
function sendDecision(res,[code,body]) {
  if (body?.verified || body?.settingsPayload) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Knock-Settings', body.verified ? 'verified' : body.settingsPayload);
    delete body.settingsPayload;
  }
  if (body?.wifiPayload) {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Knock-Wifi', body.wifiPayload);
    delete body.wifiPayload;
  }
  if (body?.wakeSeconds) res.setHeader('X-Knock-Wake-Seconds', body.wakeSeconds);
  if (body?.command) res.setHeader('X-Knock-Command', body.command);
  res.writeHead(code); res.end(body?JSON.stringify(body):'');
}

/** Start all three listeners and the optional GeoIP refresh schedule. */
function serve() {
  const portal=require('./portal');
  initialize();portal.init();require('./geo').start();
  dnsGrants.start();
  const route=engine(Date.now,portal.allowed,portal.store,require('./audit').record);
  const proxy=process.env.TRUSTED_PROXY || 'ix-traefik-traefik-1';
  for(const port of [9000,9001,9002]) {
    const admin=port===9002, verify=port===9001;
    const server=http.createServer({requestTimeout:10000,headersTimeout:8000,maxHeaderSize:32768},async(req,res)=>{
      portal.securityHeaders(res);
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Content-Type','application/json');
      try {
        // The loopback health check probes storage without relying on proxy DNS.
        if(req.socket.remoteAddress==='127.0.0.1' && req.url==='/health' && req.method==='GET') {
          effective();portal.store();
          if(!Array.isArray(read('authorizations'))) throw Error('Invalid storage');
          fs.accessSync(dir,fs.constants.W_OK);
          res.writeHead(204); return res.end();
        }
        const ip=client(req.socket.remoteAddress,await dns.resolve4(proxy),req.headers['x-forwarded-for']);
        if(admin||(!verify&&req.url!=='/api/v1/knock'))return await portal.handle(req,res,admin,ip,proxy);
        sendDecision(res,route(verify,req.method,req.url,req.headers,ip));
      } catch(e) {
        console.error('Request failed',e.code||'configuration or storage error');
        res.writeHead(503); res.end();
      }
    });
    server.listen(port,'0.0.0.0');
  }
}
// #endregion

// #region Exports and CLI dispatch
module.exports={sendDecision,settingsEnvelope,wifiEnvelope,engine,hash,write,client,read,initialize,effective,manage,dir,valid,permanentRules,validate};
if(require.main===module) {
  const [op,name,...apps]=process.argv.slice(2);
  if(!op) serve();
  else if(op==='reset-admin') {
    try {
      if (apps.length || (name !== undefined && name !== '--reset-mfa'))
        throw Error('Usage: node /app/app.js reset-admin [--reset-mfa]');
      const recovery = require('./portal').issueRecovery(name === '--reset-mfa');
      console.error('Single-use admin recovery key. Expires in 10 minutes. Keep it private.');
      console.error(name ? 'Redeeming this key also removes administrator MFA.' : 'Administrator MFA is preserved.');
      console.log(recovery);
    } catch (err) {
      console.error(err.status ? err.message : 'Cannot issue recovery key. Check command arguments, data volume and permissions.');
      process.exitCode = 1;
    }
  }
  else if(op==='health') {
    const ports=[9000,9001,9002];
    Promise.all(ports.map(port=>fetch('http://127.0.0.1:'+port+'/health',{signal:AbortSignal.timeout(3000)})))
      .then(results=>process.exit(results.every(r=>r.status===204)?0:1)).catch(()=>process.exit(1));
  } else { initialize(); manage(op,name,apps); }
}

// #endregion
