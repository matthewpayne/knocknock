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
function decide(ip,scope,state,now=Date.now()) {
  if(!isIP(ip)||ip.includes('%')) throw Error('Invalid IP');
  const permanent=core().permanentRules(core().effective().permanent_ips).matches(ip);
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
function diagnose(ip,app,state) {
  const result=decide(ip,'app:'+app,state);
  const c=core();
  const api=c.effective().users.some(k=>k.apps.includes(app)&&c.read('authorizations',[])
    .some(g=>g.digest===k.digest&&g.ip===ip&&g.until>Date.now()&&g.until<=Date.now()+720*3600000));
  const portal=require('./portal').allowed(ip,app,state);
  return {...result,api,portal,paused:!!state.paused,
    allowed:!state.paused&&!result.blocked&&(result.permanent||api||portal)};
}
module.exports={list,save,decide,diagnose};
