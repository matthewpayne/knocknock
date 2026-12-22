'use strict';
const {isIP}=require('node:net');
const geo=require('./geo');
const core=()=>require('./app');
let cache;
function rules() {
  if(!cache) cache=core().read('blocks',[]).map(compile);
  return cache;
}
function compile(rule) {
  return {...rule,filter:core().permanentRules(rule.entries)};
}
function list() {
  return rules().map(({filter,...r})=>r);
}
function save(next) {
  const compiled=next.map(compile);
  core().write('blocks',next);
  cache=compiled;
}
function decide(ip,scope,state,now=Date.now(),config=core().effective()) {
  if(!isIP(ip)||ip.includes('%')) throw Error('Invalid IP');
  const permanent=core().permanentRules(config.permanent_ips).matches(ip);
  const country=geo.country(ip);
  const matches=rules().filter(r=>(!r.until||r.until>now)&&
    (!r.scope||r.scope===scope)&&r.filter.matches(ip));
  const policy=state.countryPolicy;
  if(policy && policy.mode!=='off' && (!country ? policy.unknown :
    policy.countries.includes(country)===(policy.mode==='deny'))) {
    matches.push({...policy,name:'Country policy'});
  }
  const reasons=matches.map(r=>({name:r.name,result:r.monitor?'Monitor only':
    permanent&&!r.override?'Permanent allow wins':r.override?'Deny overrides allows':'Denied'}));
  return {permanent,country,blocked:matches.some(r=>!r.monitor&&(!permanent||r.override)),reasons};
}
function applications(state, config) {
  const names = new Map(state.apps.map(a => [a.slug, a.name]));
  for (const owner of [...state.users, ...config.users]) {
    for (const slug of owner.apps) if (!names.has(slug)) names.set(slug, slug);
  }
  return Array.from(names, ([slug, name]) => ({slug, name}))
    .sort((a,b) => a.name.localeCompare(b.name));
}

function diagnose(ip, app, state) {
  const c = core(), config = c.effective(), now = Date.now();
  const catalog = applications(state, config);
  const grants = c.read('authorizations', []);
  const activeKeys = config.users.filter(k => grants.some(g => g.digest === k.digest &&
    g.ip === ip && g.until > now && g.until <= now + 720 * 3600000));
  const { hasGrant } = require('./portal');
  function inspect({slug, name}) {
    const result = decide(ip, 'app:' + slug, state, now, config);
    const users = state.users.filter(u => hasGrant(state, u, ip, slug)).map(u => u.name);
    const keys = activeKeys.filter(k => k.apps.includes(slug)).map(k => k.name);
    const api = keys.length > 0, portal = users.length > 0;
    return {...result, slug, name, users, keys, api, portal, paused: !!state.paused,
      allowed: !state.paused && !result.blocked && (result.permanent || api || portal)};
  }
  if (app === '*') return {results: catalog.map(inspect), country: geo.country(ip), paused: !!state.paused};
  return inspect(catalog.find(a => a.slug === app) || {slug:app,name:app});
}
module.exports={list,save,decide,diagnose,applications};
