// SPDX-License-Identifier: MIT
// Development only. This entry point is deliberately absent from the container.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const https = require('node:https');
const {randomBytes, X509Certificate} = require('node:crypto');
const {execFileSync} = require('node:child_process');
const {createInterface} = require('node:readline/promises');

const token = () => randomBytes(16).toString('hex');
const loopback = '127.0.0.1';
const adminIP = '192.168.250.10';
const visitorIP = '192.0.2.20';

function profile(demo) {
  const base = process.platform === 'win32' ? process.env.LOCALAPPDATA : process.env.XDG_STATE_HOME;
  const dir = path.resolve(base || path.join(os.homedir(),'.local','state'),'Knocknock',demo?'demo':'dev');
  const suffix = demo ? '-demo.localhost:8444' : '.localhost:8443';
  return {dir,demo,port:demo?8444:8443,admin:'knock-admin'+suffix,portal:'knock'+suffix};
}

// Never consult a deployment's DATA_DIR, trusted proxy or environment limits.
function configure(p) {
  for (const name of ['AUTHORIZATION_HOURS','MAX_FAILED_ATTEMPTS','LOCKOUT_MINUTES','PERMANENT_IPS','TRUSTED_PROXY'])
    delete process.env[name];
  Object.assign(process.env,{
    DATA_DIR:path.join(p.dir,'data'), ADMIN_CIDRS:adminIP+'/32',
    ADMIN_ORIGIN:'https://'+p.admin, PORTAL_ORIGIN:'https://'+p.portal,
  });
}

function tls(p) {
  const folder=path.join(p.dir,'certificates');
  fs.mkdirSync(folder,{recursive:true,mode:0o700});
  const key=path.join(folder,'key.pem'), cert=path.join(folder,'cert.pem');
  const hosts=[p.admin,p.portal].map(host=>host.split(':')[0]);
  if (!fs.existsSync(key) && !fs.existsSync(cert)) {
    const gitSSL=path.join(process.env.ProgramFiles || 'C:\\Program Files','Git','usr','bin','openssl.exe');
    const openssl=process.platform==='win32' && fs.existsSync(gitSSL)?gitSSL:'openssl';
    try {
      execFileSync(openssl,['req','-x509','-newkey','rsa:2048','-nodes','-days','365',
        '-subj','/CN='+hosts[0],'-addext','subjectAltName='+hosts.map(h=>'DNS:'+h).join(','),
        '-addext','basicConstraints=critical,CA:FALSE','-addext','extendedKeyUsage=serverAuth',
        '-keyout',key,'-out',cert],{stdio:'pipe',windowsHide:true});
    } catch {
      throw Error('Install OpenSSL 1.1.1+ or Git for Windows, or supply key.pem and cert.pem in '+folder);
    }
  }
  const certificate=new X509Certificate(fs.readFileSync(cert));
  if (!hosts.every(host=>certificate.checkHost(host)) || Date.parse(certificate.validTo)<=Date.now())
    throw Error('Replace the expired or mismatched certificate in '+folder);
  console.log('Local certificate SHA-256',certificate.fingerprint256);
  return {key:fs.readFileSync(key),cert:fs.readFileSync(cert)};
}

function seed(core,portal) {
  const s=portal.store();
  s.apps=[{slug:'media',name:'Media library',icon:'fluent:video',url:'https://media.example.test',
    enabled:true,order:1,description:'Fictional application for local testing'}];
  s.users=['Alex','Sam'].map(name=>({id:token(),name,email:name.toLowerCase()+'@example.test',
    policy:'tap',apps:['media'],enabled:true,days:30,hours:24}));
  const now=Date.now();
  const device={id:token(),uid:s.users[0].id,name:'Demo tablet',created:now,
    digest:core.hash(token()),until:now+30*86400000};
  s.devices.push(device);
  s.users[0].grant={ip:'198.51.100.8',device:device.id,until:now+86400000};
  core.write('portal',s);
  const config=core.read('config');
  config.permanent_ips=['203.0.113.0/28'];
  core.write('config',core.validate(config));
}

// Only the numeric limits and validated IP/CIDR entries can cross profiles.
function importRules(core,file) {
  let source;
  try { source=JSON.parse(fs.readFileSync(file,'utf8')); }
  catch { throw Error('Cannot read configuration. Supply a readable JSON file.'); }
  const local=core.read('config');
  if (source?.version!==1) throw Error('Expected a version 1 config.json');
  core.write('config',core.validate({...local,settings:source.settings,permanent_ips:source.permanent_ips}));
}

function handler(p,core,portal) {
  const route=core.engine(Date.now,portal.allowed,portal.store,require('../src/audit').record);
  return async (req,res)=>{
    const admin=req.headers.host===p.admin;
    if (req.socket.remoteAddress!==loopback || (!admin && req.headers.host!==p.portal) ||
        req.socket.servername!==req.headers.host.split(':')[0]) return res.writeHead(403).end();
    const ip=admin?adminIP:visitorIP;
    // Only this loopback harness synthesizes proxy context. Ignore client claims.
    for (const key of Object.keys(req.headers))
      if (key.startsWith('x-forwarded-') || key==='forwarded') delete req.headers[key];
    req.headers['x-forwarded-for']=ip;
    req.headers['x-forwarded-proto']='https';
    try {
      if (!admin && (req.url==='/api/v1/knock' || req.url.startsWith('/verify/'))) {
        portal.securityHeaders(res);
        res.setHeader('Cache-Control','no-store');
        res.setHeader('Content-Type','application/json');
        return core.sendDecision(res,route(req.url.startsWith('/verify/'),req.method,req.url,req.headers,ip));
      }
      if (req.method==='GET' && req.url==='/') {
        const end=res.end.bind(res);
        res.end=body=>end(typeof body==='string' ? body.replace('<body>',
          '<body><aside data-local-development style="text-align:center;background:#ffdf84;color:#152437;padding:6px">Local development · '+
          (p.demo?'Demo':'Personal')+' · Simulated client '+ip+'</aside>') : body);
      }
      await portal.handle(req,res,admin,ip,'Local development');
    } catch { if (!res.headersSent) res.writeHead(503); res.end(); }
  };
}

async function main(args) {
  const p=profile(args.includes('--demo'));
  configure(p);
  const reset=args.includes('--reset'), importing=args.includes('--import');
  if (reset && importing) throw Error('Choose reset or import.');
  fs.mkdirSync(p.dir,{recursive:true,mode:0o700});
  const tlsOptions=tls(p);
  // Reserve this profile's port before modifying data, including during reset.
  const server=https.createServer(tlsOptions);
  const offline=(_req,res)=>res.writeHead(503).end();
  server.on('request',offline);
  await new Promise((resolve,reject)=>server.once('error',reject).listen(p.port,loopback,resolve));
  let ready=false;
  try {
    const core=require('../src/app'), portal=require('../src/portal');
    const file=path.join(core.dir,'portal.json');
    if (reset || importing) {
      const rl=createInterface({input:process.stdin,output:process.stdout});
      const word=reset?'RESET':'IMPORT';
      try {
        const prompt=reset?'Archive this local profile and start fresh':'Replace local limits and permanent IP rules';
        if (await rl.question(prompt+' in '+core.dir+'? Type '+word+' to continue: ')!==word) return;
      } finally { rl.close(); }
      if (reset && fs.existsSync(core.dir)) {
        const backup=path.join(p.dir,'archive-'+Date.now());
        fs.renameSync(core.dir,backup);
        console.log('Previous local data archived in',backup);
      }
    }
    const fresh=!fs.existsSync(file);
    core.initialize();
    portal.init();
    if (p.demo && fresh) seed(core,portal);
    if (importing) {
      const input=args[args.indexOf('--import')+1];
      if (!input || input.startsWith('--')) throw Error('Supply a config.json path after --import');
      importRules(core,input);
      console.log('Imported limits and permanent IP rules only.');
    }
    if (reset || importing) return;
    server.removeListener('request',offline);
    server.on('request',handler(p,core,portal));
    console.log('Local data',core.dir);
    console.log('HTTPS uses a local certificate. No trust settings were changed.');
    console.log('Knocknock Admin',process.env.ADMIN_ORIGIN);
    console.log('Knocknock',process.env.PORTAL_ORIGIN);
    if (!portal.store().admin) console.log('One-time local setup key',core.read('setup').key);
    console.log('Development server ready. Press Ctrl+C to stop.');
    ready=true;
  } finally {
    if (!ready) server.close();
  }
}

module.exports={profile,configure,handler,importRules,seed,tls};
if (require.main===module) main(process.argv.slice(2)).catch(error=>{
  console.error(error.code==='EADDRINUSE'?'Stop the running local server for this profile first.':error.message);
  process.exitCode=1;
});
