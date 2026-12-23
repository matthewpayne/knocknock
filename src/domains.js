// SPDX-License-Identifier: MIT
/** DNS grants are snapshots. ForwardAuth never waits on DNS. */
'use strict';
const {Resolver} = require('node:dns').promises;
const {isIP} = require('node:net');
const {randomUUID} = require('node:crypto');
const core = () => require('./app');
const minute = 60000, day = minute * 1440;
const defaults = {provider:'secure',servers:[], min:5, max:60, retry:5, grace:24, retention:90, limit:32};
const history = () => core().read('dns-history', []);
const busy = new Set();

function check(ok, message) {
  if (!ok) throw Object.assign(Error(message), {status:400});
}
function integer(n, min, max) {
  check(Number.isInteger(n) && n >= min && n <= max, 'Enter a number from ' + min + ' to ' + max);
  return n;
}
function settings(b) {
  const servers = [...new Set(String(b.servers || '').split(/[\s,]+/).filter(Boolean))];
  check(servers.length <= 4 && servers.every(ip => isIP(ip) && !ip.includes('%')), 'Use up to four DNS server IPs');
  const min = integer(b.min,1,1440);
  check(['secure','system','custom'].includes(b.provider) && (b.provider!=='custom'||servers.length),
    'Choose a resolver and supply server IPs for custom DNS');
  return {provider:b.provider,servers, min, max:integer(b.max,min,1440), retry:integer(b.retry,1,1440),
    grace:integer(b.grace,0,168), retention:integer(b.retention,1,365), limit:integer(b.limit,1,256)};
}

/** Independent, inherited, or a subset bounded by the current user's permissions. */
function permission(s, b) {
  const uid = b.uid || '';
  const user = s.users.find(u => u.id === uid);
  check(!uid || user, 'Choose an existing user');
  const inherit = !!uid && b.inherit === true;
  const apps = inherit ? [] : b.apps;
  check(Array.isArray(apps) && (inherit || apps.length) &&
    apps.every(a => typeof a === 'string' && core().valid(a) && (!user || user.apps.includes(a))),
    'Choose applications assigned to this user or inherit all');
  return {uid, inherit, apps:[...new Set(apps)]};
}
function scopes(s, item) {
  if (!item.uid) return item.apps;
  const user = s.users?.find(u => u.id === item.uid && u.enabled);
  return !user ? [] : item.inherit ? user.apps : item.apps.filter(a => user.apps.includes(a));
}
function owner(s, item) {
  return item.uid ? s.users.find(u => u.id === item.uid)?.name || 'Deleted user' : '';
}
function active(s, d, now) {
  return d.enabled && (!d.expires || d.expires > now) && scopes(s,d).length > 0;
}
function addresses(d, now) {
  return Object.values(d.records).flatMap(r => r.validUntil > now ? r.ips : []);
}
function matches(s, ip, slug, now) {
  if (!s.domains?.length) return [];
  const canonical = value => isIP(value)===6 && !value.includes('%') ?
    new URL('http://['+value+']/').hostname : value;
  const client = canonical(ip);
  return s.domains.filter(d => active(s,d,now) && scopes(s,d).includes(slug) &&
    addresses(d,now).some(value=>canonical(value)===client))
    .map(d => ({name:d.name, host:d.host, mode:d.mode, owner:owner(s,d)}));
}
function save(s,b) {
  const old = s.domains?.find(d => d.id === b.id);
  check(!b.id || old, 'Unknown domain');
  const host = String(b.host || '').trim().toLowerCase().replace(/\.$/,'');
  check(host.length <= 253 && host.includes('.') && !isIP(host) &&
    host.split('.').every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /[a-z]/.test(host.split('.').at(-1)), 'Enter a full domain name without a URL or wildcard');
  const name = String(b.name || '').trim();
  check(name && name.length <= 80 && ['both','A','AAAA'].includes(b.family) &&
    ['standard','trusted','monitor'].includes(b.mode), 'Check the name, record type and policy');
  const expires = b.never === true ? null : b.expires ?? (old ? old.expires : Date.now()+90*day);
  check(expires === null || (Number.isSafeInteger(expires) && expires > 0 && expires < 8640000000000000),
    'Choose a valid expiration date');
  const d = {id:old?.id || randomUUID(), revision:randomUUID(), name, host, expires,
    family:b.family, mode:b.mode, enabled:b.enabled === true, private:b.private === true,
    interval:integer(b.interval ?? 0,0,1440), ...permission(s,b), records:{}, next:0};
  check(d.apps.every(a=>s.apps.some(x=>x.slug===a)), 'Choose configured applications');
  if (old && old.host===host && old.family===d.family && old.private===d.private &&
      old.enabled && d.enabled && active(s,old,Date.now()) && old.mode===d.mode &&
      old.uid===d.uid && old.inherit===d.inherit && JSON.stringify(old.apps)===JSON.stringify(d.apps)) {
    d.records = old.records;
    d.checked = old.checked;
  }
  s.domains ||= [];
  check(old || s.domains.length < 100, 'Maximum 100 domains');
  if (old) s.domains[s.domains.indexOf(old)] = d;
  else s.domains.push(d);
  return d;
}

// Only global unicast is accepted by default. Private opt-in covers RFC1918 and ULA.
const ranges = entries => core().permanentRules(entries).matches;
let filters;
function safe(ip, allowPrivate) {
  if (!isIP(ip) || ip.includes('%')) return false;
  filters ||= {
    private:ranges(['10.0.0.0/8','172.16.0.0/12','192.168.0.0/16','fc00::/7']),
    excluded:ranges(['0.0.0.0/8','100.64.0.0/10','127.0.0.0/8','169.254.0.0/16','192.0.0.0/24',
      '192.0.2.0/24','192.88.99.0/24','198.18.0.0/15','198.51.100.0/24','203.0.113.0/24',
      '224.0.0.0/3','2001::/23','2001:db8::/32','2002::/16','3fff::/20']),
    global6:ranges(['2000::/3'])
  };
  if (filters.private(ip)) return !!allowPrivate;
  return (isIP(ip)===4 || filters.global6(ip)) && !filters.excluded(ip);
}

/** Fail over only on transport or resolver failures. Never downgrade to plaintext. */
async function secureLookup(host,type,request=fetch) {
  for (const endpoint of ['https://cloudflare-dns.com/dns-query','https://dns.google/resolve']) {
    try {
      const url = new URL(endpoint);
      url.searchParams.set('name',host);
      url.searchParams.set('type',type);
      const response = await request(url,{headers:{accept:'application/dns-json'},
        redirect:'error',signal:AbortSignal.timeout(5000)});
      if (!response.ok) continue;
      const data = await response.json();
      if (data.TC) continue;
      if (data.Status === 3) return [];
      if (data.Status !== 0) continue;
      const normalize = value => value.toLowerCase().replace(/\.$/,'');
      const records = data.Answer || [];
      let name = host, ttl = Infinity;
      for (let i=0;i<16;i++) {
        const alias = records.find(a=>a.type===5 && normalize(a.name)===name);
        if (!alias) break;
        ttl = Math.min(ttl,alias.TTL);
        name = normalize(alias.data);
      }
      return records.filter(a=>a.type===(type==='A'?1:28) && normalize(a.name)===name)
        .map(a=>({address:a.data,ttl:Math.min(ttl,a.TTL)}));
    } catch { /* Try the next HTTPS provider. */ }
  }
  throw Object.assign(Error('Encrypted DNS failed'),{code:'DoH unavailable'});
}
function makeResolver(config) {
  if (config.provider==='secure') return {
    resolve4:host=>secureLookup(host,'A'),resolve6:host=>secureLookup(host,'AAAA')
  };
  const resolver = new Resolver({timeout:3000,tries:2});
  if (config.provider==='custom') resolver.setServers(config.servers);
  return resolver;
}
/** An empty answer revokes immediately. Only transient errors get a bounded grace window. */
async function resolve(d, config, resolver, now = Date.now) {
  const records = {};
  let delay = d.interval || config.max;
  await Promise.all((d.family === 'both' ? ['A','AAAA'] : [d.family]).map(async family => {
    const old = d.records[family];
    let answers;
    try {
      answers = await resolver[family === 'A' ? 'resolve4' : 'resolve6'](d.host,{ttl:true});
    } catch (err) {
      if (['ENODATA','ENOTFOUND'].includes(err.code)) answers = [];
      else {
        const until = Math.min(old?.validUntil || 0, (old?.failedAt || now()) + config.grace*60*minute);
        records[family] = {ips:until > now() ? old.ips : [], validUntil:until, success:old?.success,
          failedAt:old?.failedAt || now(), error:err.code || 'DNS error'};
        delay = Math.min(delay,config.retry);
        return;
      }
    }
    const ips = [...new Set(answers.map(a => a.address))].sort();
    const valid = ips.filter(ip => isIP(ip) === (family==='A'?4:6) && safe(ip,d.private));
    for (const a of answers) if (!d.interval && Number.isFinite(a.ttl))
      delay = Math.min(delay,Math.max(config.min,a.ttl/60));
    records[family] = {ips:valid, success:now(), error:valid.length !== ips.length ?
      'Excluded ' + (ips.length-valid.length) + ' unsafe address(es)' : ''};
  }));
  const next = now()+delay*minute;
  const all = Object.values(records);
  if (all.some(r=>r.ips.length>config.limit) || all.reduce((n,r)=>n+r.ips.length,0)>config.limit)
    for (const r of all) Object.assign(r,{ips:[],error:'Address limit exceeded'});
  for (const r of all) if (!r.failedAt) r.validUntil = next + config.grace*60*minute;
  return {records,next};
}

// Reload the latest snapshot after DNS I/O. Edits, removals and user suspensions win.
async function refresh(id, manual=false) {
  const portal = require('./portal');
  const s = portal.store(), d = s.domains?.find(x => x.id === id);
  if (!d || !active(s,d,Date.now()) || (!manual && d.next > Date.now()) || busy.has(d.revision)) return;
  busy.add(d.revision);
  try {
    const config = s.dns || defaults;
    const resolver = makeResolver(config);
    const result = await resolve(d,config,resolver);
    const latest = portal.store(), current = latest.domains?.find(x => x.revision === d.revision);
    const at = Date.now();
    if (!current || !active(latest,current,at)) return;
    const before = Object.values(current.records).flatMap(r=>r.ips).sort();
    Object.assign(current,result,{checked:at});
    const after = addresses(current,at).sort();
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      const entry = {id,host:d.host,at,before,after};
      // Persist the new grant even if history storage is unavailable.
      portal.log(latest,'DNS addresses changed','system',d.host + ' · ' + before.length + ' → ' + after.length);
      core().write('dns-history',[entry,...recent(config)].slice(0,1000));
    } else core().write('portal',latest);
  } finally { busy.delete(d.revision); }
}
function recent(config) {
  return history().filter(h => h.at > Date.now()-config.retention*day);
}
function info(s) {
  const dns = s.dns || defaults, now = Date.now();
  return {dns, domains:(s.domains || []).map(({revision,...d})=>({...d,
    owner:owner(s,d), effective:scopes(s,d), addresses:addresses(d,now),
    status:!d.enabled?'Disabled':d.expires && d.expires<=now?'Expired':!active(s,d,now)?'Suspended':
      busy.has(revision)?'Resolving':!d.checked?'Pending':!addresses(d,now).length?'No usable addresses':
      Object.values(d.records).some(r=>r.failedAt)?'DNS error':d.mode==='monitor'?'Monitor only':'Active'}))};
}
async function refreshAll(manual=false) {
  const s = require('./portal').store();
  const queue = (s.domains || []).filter(d=>active(s,d,Date.now()) && (manual || d.next<=Date.now()));
  async function worker() {
    while (queue.length) await refresh(queue.shift().id,manual);
  }
  await Promise.all(Array.from({length:Math.min(queue.length,4)},worker));
}
function start() {
  let running = false, cleanup = 0;
  async function tick() {
    if (running) return;
    running = true;
    try {
      if (Date.now() >= cleanup) {
        const config = require('./portal').store().dns || defaults;
        const keep = recent(config);
        if (keep.length !== history().length) core().write('dns-history',keep);
        cleanup = Date.now()+day;
      }
      await refreshAll();
    } catch { console.error('DNS refresh failed. Check private storage and DNS settings.'); }
    finally { running = false; }
  }
  tick();
  setInterval(tick,10000).unref();
}
module.exports={defaults,settings,permission,scopes,owner,save,active,matches,safe,resolve,secureLookup,
  info,refresh,refreshAll,start,recent};
