'use strict';
const fs = require('node:fs'), path = require('node:path'), http = require('node:http');
const {randomBytes, createHash} = require('node:crypto');
const {isIP, BlockList} = require('node:net');
const dns = require('node:dns').promises;
const dir = process.env.DATA_DIR || '/data';
const hash = s => createHash('sha256').update(s).digest('hex');
const valid = s => /^[a-zA-Z0-9_-]{1,48}$/.test(s || '');
function read(file, fallback) {
  try { return JSON.parse(fs.readFileSync(path.join(dir,file+'.json'),'utf8')); }
  catch(e) { if(e.code==='ENOENT') return fallback; throw e; }
}
function write(file,data) {
  const dest = path.join(dir,file+'.json'), tmp=dest+'.'+randomBytes(8).toString('hex');
  fs.writeFileSync(tmp, JSON.stringify(data,null,2)+'\n',{mode:0o600,flag:'wx',flush:true});
  fs.renameSync(tmp,dest);
}
const defaults = {authorization_hours:24, max_failed_attempts:6, lockout_minutes:15};
const ranges = {authorization_hours:720, max_failed_attempts:100, lockout_minutes:1440};
// Separate address families so IPv4-mapped IPv6 cannot match an IPv4 rule.
let cachedRules;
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
function manage(op,name,apps) {
  const config=validate(read('config'));
  const list=config.users;
  if(op==='list') {
    const grants=read('authorizations',[]);
    for(const k of list) {
      const g=grants.find(g=>g.digest===k.digest&&g.until>Date.now());
      console.log(k.name,k.apps.join(','),g?g.ip+' until '+new Date(g.until).toISOString():'inactive');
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
function engine(clock=Date.now,portalAllowed=()=>false,portalState=()=>({})) {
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
    const {users,settings,permanent_ips}=effective();
    const scope=verify&&match?'app:'+match[1]:'public';
    if(require('./network').decide(ip,scope,state,now).blocked)return [403];
    if(verify) {
      if(!match||method!=='GET') return [403];
      const active=permanentRules(permanent_ips).matches(ip)||users.some(k=>k.apps.includes(match[1])&&grants.some(g=>g.digest===k.digest&&g.ip===ip&&Number.isSafeInteger(g.until)&&g.until>now&&g.until<=now+720*3600000));
      return [active||portalAllowed(ip,match[1],state)?204:403];
    }
    if(method!=='POST'||url!=='/api/v1/knock') return [404];
    let f=failures.get(ip);
    if(!f||f.end<=now) f={end:now+settings.lockout_minutes*60000,count:0};
    if(f.count>=settings.max_failed_attempts) return [429];
    const token=/^Bearer ([a-f0-9]{64})$/i.exec(headers.authorization||'');
    const k=token&&users.find(k=>k.digest===hash(token[1]));
    if(!k) {
      if(failures.size>=4096) failures.delete(failures.keys().next().value);
      f.count++; failures.set(ip,f); return [401];
    }
    const until=now+settings.authorization_hours*3600000;
    const next=grants.filter(g=>g.digest!==k.digest&&g.until>now);
    next.push({digest:k.digest,ip,until});
    write('authorizations',next); grants=next;
    console.log(new Date(now).toISOString(),'renewed',k.name);
    return [200,{expires:new Date(until).toISOString(),applications:k.apps}];
  };
}
function client(peer,allowed,xff) {
  if(!allowed.includes(peer)||typeof xff!=='string') return '';
  const ip=xff.split(',').at(-1).trim();
  return isIP(ip)?ip:'';
}
function serve() {
  const portal=require('./portal');
  initialize();portal.init();require('./geo').start();
  const route=engine(Date.now,portal.allowed,portal.store);
  const proxy=process.env.TRUSTED_PROXY || 'ix-traefik-traefik-1';
  for(const port of [9000,9001,9002]) {
    const admin=port===9002, verify=port===9001;
    const server=http.createServer({requestTimeout:10000,headersTimeout:8000,maxHeaderSize:32768},async(req,res)=>{
      portal.securityHeaders(res);
      res.setHeader('Cache-Control','no-store');
      res.setHeader('Content-Type','application/json');
      try {
        if(req.socket.remoteAddress==='127.0.0.1' && req.url==='/health' && req.method==='GET') {
          effective();portal.store();
          if(!Array.isArray(read('authorizations'))) throw Error('Invalid storage');
          fs.accessSync(dir,fs.constants.W_OK);
          res.writeHead(204); return res.end();
        }
        const ip=client(req.socket.remoteAddress,await dns.resolve4(proxy),req.headers['x-forwarded-for']);
        if(admin||(!verify&&req.url!=='/api/v1/knock'))return await portal.handle(req,res,admin,ip);
        const [code,body]=route(verify,req.method,req.url,req.headers,ip);
        res.writeHead(code); res.end(body?JSON.stringify(body):'');
      } catch(e) {
        console.error('Request failed',e.code||'configuration or storage error');
        res.writeHead(503); res.end();
      }
    });
    server.listen(port,'0.0.0.0');
  }
}
module.exports={engine,hash,write,client,read,initialize,effective,manage,dir,valid,permanentRules,validate};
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
