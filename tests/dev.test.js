// SPDX-License-Identifier: MIT
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const https=require('node:https');
const dev=require('../scripts/dev');

test('isolated development portals, sample accounts and config import',async t=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'knock-dev-test-'));
  process.env.LOCALAPPDATA=process.env.XDG_STATE_HOME=root;
  process.env.DATA_DIR=path.join(root,'never-use');
  process.env.PERMANENT_IPS='0.0.0.0/0';
  const p=dev.profile(true);
  assert.notEqual(dev.profile(false).dir,p.dir);
  dev.configure(p);
  assert.equal(process.env.DATA_DIR,path.join(p.dir,'data'));
  assert.equal(process.env.PERMANENT_IPS,undefined);
  const core=require('../src/app'),portal=require('../src/portal');
  const tls=dev.tls(p);
  core.initialize();
  portal.init();
  dev.seed(core,portal);
  const server=https.createServer(tls,dev.handler(p,core,portal));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    require('../src/audit').close();
    if (path.dirname(root)===path.resolve(os.tmpdir()) && path.basename(root).startsWith('knock-dev-test-'))
      fs.rmSync(root,{recursive:true,force:true});
  });
  const call=(host,url,body,headers={})=>new Promise((resolve,reject)=>{
    const request=https.request({hostname:'127.0.0.1',port:server.address().port,
      servername:host.split(':')[0],ca:tls.cert,agent:false,path:url,method:body?'POST':'GET',
      headers:{host,origin:'https://'+host,'content-type':'application/json','x-knock-ui':'1',...headers}},
      response=>{
        let data='';
        response.on('data',chunk=>data+=chunk);
        response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,data}));
      });
    request.on('error',reject);
    request.end(body?JSON.stringify(body):undefined);
  });
  const state={action:'state'};
  for (const host of [p.admin,p.portal]) {
    const page=await call(host,'/');
    assert.equal(page.status,200);
    assert.match(page.data,/Local development/);
  }
  assert.equal((await call(p.admin,'/',null,{host:'foreign.example'})).status,403);
  assert.equal((await call(p.admin,'/portal',state,{origin:'https://'+p.portal})).status,403);
  assert.equal((await call(p.portal,'/verify/media',null,{'x-forwarded-for':'198.51.100.8'})).status,403);
  assert.equal((await call(p.portal,'/api/v1/knock',{})).status,401);
  assert.equal(JSON.parse((await call(p.admin,'/portal',state)).data).setup,true);
  const setup=await call(p.admin,'/portal',{action:'setup',url:process.env.PORTAL_ORIGIN,
    username:'developer',password:'local-test-password-123',setup:core.read('setup').key,
    days:90,daysMax:5,brand:portal.store().brand});
  assert.equal(setup.status,200,setup.data);
  const cookie=setup.headers['set-cookie'][0].split(';')[0];
  const info=JSON.parse((await call(p.admin,'/portal',state,{cookie})).data).data;
  assert.equal(info.users.length,2);
  assert.equal(info.devices.length,1);
  assert.equal(info.management.client,'192.168.250.10');
  assert.equal(JSON.parse((await call(p.portal,'/portal',state,{cookie})).data).data,undefined);
  const source=path.join(root,'source.json');
  const incoming={...core.read('config'),users:[{name:'private'}],permanent_ips:['192.0.2.20'],secret:'omit'};
  fs.writeFileSync(source,JSON.stringify(incoming));
  dev.importRules(core,source);
  assert.equal((await call(p.portal,'/verify/media')).status,204);
  assert.deepEqual(core.read('config').users,[]);
  assert.equal(core.read('config').secret,undefined);
  fs.writeFileSync(source,JSON.stringify({...incoming,permanent_ips:['bad']}));
  assert.throws(()=>dev.importRules(core,source),/Invalid permanent/);
  assert.deepEqual(core.read('config').permanent_ips,['192.0.2.20']);
  assert.equal(fs.existsSync(path.join(root,'never-use')),false);
});
