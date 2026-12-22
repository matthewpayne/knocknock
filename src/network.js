// SPDX-License-Identifier: MIT
/**
 * @file Knocknock network policy evaluation and read-only diagnostics.
 * A network pass still requires an application grant or permanent allow.
 */

/**
 * @typedef {Object} NetworkRule
 * @property {string} id
 * @property {string} name
 * @property {string[]} entries
 * @property {string} scope - Empty for all public routes, public for portal/API, or app:<slug>.
 * @property {boolean} monitor - Report without enforcement.
 * @property {boolean} override - An enforced match can supersede a permanent allow.
 * @property {number|null} until - Expiration in epoch milliseconds, null for permanent.
 */
/**
 * @typedef {{blocked:boolean, permanent:boolean, country:string|null,
 *   reasons:Array<{name:string,result:string}>}} PolicyResult
 */
/**
 * @typedef {PolicyResult & {slug:string, name:string, users:string[], keys:string[],
 *   api:boolean, portal:boolean, paused:boolean, allowed:boolean}} DiagnosticResult
 */
/** @typedef {{results:DiagnosticResult[], country:string|null, paused:boolean}} DiagnosticReport */
'use strict';
const {isIP}=require('node:net');
const geo=require('./geo');
const core=()=>require('./app');
let cache;
/** Compile stored rules on first use in this process. */
function rules() {
  if(!cache) cache=core().read('blocks',[]).map(compile);
  return cache;
}
/** Attach an in-memory matcher to a persisted rule. */
function compile(rule) {
  return {...rule,filter:core().permanentRules(rule.entries)};
}
/**
 * Omit runtime matchers from the admin response.
 * @returns {NetworkRule[]}
 */
function list() {
  return rules().map(({filter,...r})=>r);
}
/**
 * Compile the complete replacement before writing it and updating the cache.
 * @param {NetworkRule[]} next
 * @returns {void}
 * @throws {Error} If compilation or persistence fails.
 */
function save(next) {
  const compiled=next.map(compile);
  core().write('blocks',next);
  cache=compiled;
}
/**
 * Evaluate scoped network restrictions, including matches in monitoring mode.
 * @param {string} ip - Trusted client address.
 * @param {string} scope - public or app:<slug>.
 * @param {import('./portal').PortalState} state
 * @param {number} [now] - Epoch milliseconds.
 * @param {import('./app').Config} [config] - Shared configuration snapshot.
 * @returns {PolicyResult} Decision before grant checks.
 * @throws {Error} On invalid IP input.
 */
function decide(ip,scope,state,now=Date.now(),config=core().effective()) {
  if(!isIP(ip)||ip.includes('%')) throw Error('Invalid IP');
  const permanent=core().permanentRules(config.permanent_ips).matches(ip);
  const country=geo.country(ip);
  const matches=rules().filter(r=>(!r.until||r.until>now)&&
    (!r.scope||r.scope===scope)&&r.filter.matches(ip));
  const policy=state.countryPolicy;
  // An unknown location follows its own policy, independent of the country list.
  if(policy && policy.mode!=='off' && (!country ? policy.unknown :
    policy.countries.includes(country)===(policy.mode==='deny'))) {
    matches.push({...policy,name:'Country policy'});
  }
  const reasons=matches.map(r=>({name:r.name,result:r.monitor?'Monitor only':
    permanent&&!r.override?'Permanent allow wins':r.override?'Deny overrides allows':'Denied'}));
  // IMPORTANT: Only enforced overrides defeat a permanent allow. Monitor matches remain visible.
  return {permanent,country,blocked:matches.some(r=>!r.monitor&&(!permanent||r.override)),reasons};
}
/**
 * Combine launcher entries and assigned scopes, including API-only applications.
 * @param {import('./portal').PortalState} state
 * @param {import('./app').Config} config
 * @returns {Array<{slug:string,name:string}>}
 */
function applications(state, config) {
  const names = new Map(state.apps.map(a => [a.slug, a.name]));
  for (const owner of [...state.users, ...config.users]) {
    for (const slug of owner.apps) if (!names.has(slug)) names.set(slug, slug);
  }
  return Array.from(names, ([slug, name]) => ({slug, name}))
    .sort((a,b) => a.name.localeCompare(b.name));
}

/**
 * Explain application decisions without renewing access.
 * @param {string} ip
 * @param {string} app - One application ID or "*" for all known scopes.
 * @param {import('./portal').PortalState} state
 * @returns {DiagnosticResult|DiagnosticReport}
 * @example
 * diagnose('192.0.2.10', '*', state);
 */
function diagnose(ip, app, state) {
  const c = core(), config = c.effective(), now = Date.now();
  const catalog = applications(state, config);
  const grants = c.read('authorizations', []);
  const activeKeys = config.users.filter(k => grants.some(g => g.digest === k.digest &&
    g.ip === ip && g.until > now && g.until <= now + 720 * 3600000));
  // Report grant owners separately from the final decision, even during a pause.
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
