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
 * @property {string} [response] - Public portal response mode or template ID.
 * @property {string} [publicReason] - Optional visitor-facing explanation.
 * @property {number|null} until - Expiration in epoch milliseconds, null for permanent.
 */
/**
 * @typedef {{blocked:boolean, permanent:boolean, country:string|null,
 *   reasons:Array<{name:string,result:string,kind:string,blocks:boolean,detail?:string}>}} PolicyResult
 */
/**
 * @typedef {PolicyResult & {slug:string, name:string, users:string[], keys:string[],
 *   api:boolean, portal:boolean, paused:boolean, allowed:boolean}} DiagnosticResult
 */
/** @typedef {{results:DiagnosticResult[], country:string|null, paused:boolean}} DiagnosticReport */
'use strict';
const {isIP}=require('node:net');
const geo=require('./geo');
const dns=require('./domains');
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
 * @param {Map} [details] - Per-report cache for admin-only match explanations.
 * @returns {PolicyResult} Decision before grant checks.
 * @throws {Error} On invalid IP input.
 */
function decide(ip,scope,state,now=Date.now(),config=core().effective(),details) {
  if(!isIP(ip)||ip.includes('%')) throw Error('Invalid IP');
  const permanent=core().permanentRules(config.permanent_ips).matches(ip);
  const domains=scope.startsWith('app:') ? dns.matches(state,ip,scope.slice(4),now) : [];
  const trusted=permanent || domains.some(d=>d.mode==='trusted');
  const country=geo.country(ip);
  const matches=rules().filter(r=>(!r.until||r.until>now)&&
    (!r.scope||r.scope===scope)&&r.filter.matches(ip));
  const policy=state.countryPolicy;
  // An unknown location follows its own policy, independent of the country list.
  if(policy && policy.mode!=='off' && (!country ? policy.unknown :
    policy.countries.includes(country)===(policy.mode==='deny'))) {
    matches.push({...policy,name:'Country policy'});
  }
  const reasons=matches.map(r=>{
    const blocks = !r.monitor && (!trusted || !!r.override);
    const reason = {name:r.name, kind:r.filter?'ip':'country', blocks,
      scope:r.scope || '', enforced:!r.monitor, override:!!r.override,
      result:r.monitor?'Monitor only':!blocks?(permanent?'Permanent allow wins':'Trusted domain wins'):
        trusted?'Overrides trusted allows':'Blocked'};
    // Presentation is selected only after enforcement. Never use it to decide access.
    if (scope === 'public' && blocks) {
      reason.id = r.id;
      reason.response = r.response;
      reason.publicReason = r.publicReason;
    }
    if (details && r.filter) {
      if (!details.has(r)) {
        // Narrow the matching list only once per rule, even for all-app reports.
        let entries = r.entries;
        while (entries.length > 1) {
          const half = Math.floor(entries.length / 2);
          const left = entries.slice(0, half);
          entries = core().permanentRules(left).matches(ip) ? left : entries.slice(half);
        }
        details.set(r, entries[0]);
      }
      reason.detail = details.get(r) + (r.scope ? ' · This application' : ' · All scopes');
    } else if (details) {
      reason.detail = !country ? 'Unknown locations are restricted' :
        policy.mode === 'allow' ? country + ' is outside the allowed countries' :
        country + ' is on the blocked list';
    }
    return reason;
  });
  return {permanent,domains,country,blocked:reasons.some(r=>r.blocks),reasons};
}
/**
 * Combine launcher entries and assigned scopes, including API-only applications.
 * @param {import('./portal').PortalState} state
 * @param {import('./app').Config} config
 * @returns {Array<{slug:string,name:string}>}
 */
function applications(state, config) {
  const names = new Map(state.apps.map(a => [a.slug, a.name]));
  for (const owner of [...state.users, ...config.users, ...(state.domains || [])]) {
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
 * @param {string} [domainId] - Check cached addresses of this saved domain instead of one IP.
 * @returns {DiagnosticResult|DiagnosticReport|object}
 * @example
 * diagnose('192.0.2.10', '*', state);
 */
function diagnose(ip, app, state, domainId) {
  const c = core(), config = c.effective(), now = Date.now();
  const catalog = applications(state, config);
  const grants = c.read('authorizations', []);
  if (domainId) {
    const domain = dns.info(state).domains.find(d=>d.id===domainId);
    if (!domain) throw Object.assign(Error('Domain no longer exists. Refresh the page.'),{status:400});
    const targets = app==='*' ? catalog : [{slug:app,name:app}];
    // A summary avoids repeating full rule details across a multi-address record.
    const addresses = [...new Set(domain.addresses)].map(address=>{
      const inspect = inspector(address);
      const allowed = targets.filter(target=>inspect(target).allowed).length;
      return {ip:address,country:geo.country(address),allowed,total:targets.length};
    });
    return {host:domain.host,name:domain.name,status:domain.status,mode:domain.mode,
      checked:domain.checked,addresses};
  }
  const inspect = inspector(ip,new Map());
  if (app === '*') return {results: catalog.map(inspect), country: geo.country(ip), paused: !!state.paused};
  return inspect(catalog.find(a => a.slug === app) || {slug:app,name:app});

  function inspector(ip,details) {
    const activeKeys = config.users.filter(k => grants.some(g => g.digest === k.digest && g.revision===k.revision &&
      g.ip === ip && g.until > now && g.until <= now + 720 * 3600000));
    // Report grant owners separately from the final decision, even during a pause.
    const { hasGrant } = require('./portal');
    return function inspect({slug, name}) {
      const result = decide(ip, 'app:' + slug, state, now, config, details);
      const users = state.users.filter(u => hasGrant(state, u, ip, slug)).map(u => u.name);
      const keys = activeKeys.filter(k => dns.scopes(state,k).includes(slug))
        .map(k => k.uid ? k.name + ' · ' + dns.owner(state,k) : k.name);
      const api = keys.length > 0, portal = users.length > 0;
      return {...result, slug, name, users, keys, api, portal, paused: !!state.paused,
        countryMode: state.countryPolicy?.mode || 'off',
        countryMonitor: !!state.countryPolicy?.monitor,
        allowed: !state.paused && !result.blocked && (result.permanent || api || portal ||
          result.domains.some(d=>d.mode!=='monitor'))};
    };
  }
}
module.exports={list,save,decide,diagnose,applications};
