// SPDX-License-Identifier: MIT
/**
 * @file Knocknock core regression scenarios using a temporary data directory and a controlled clock.
 */
const fs=require('node:fs'),assert=require('node:assert/strict');
process.env.DATA_DIR=fs.mkdtempSync('test-data-');
const {engine,write,client,read,initialize,effective,manage}=require('../src/app');
const token='a'.repeat(64), ip='192.0.2.1', second='192.0.2.2';
let now=1,run=engine(()=>now);
const knock=(addr)=>run(false,'POST','/api/v1/knock',{authorization:'Bearer '+token},addr)[0];
const verify=(addr,app='jellyfin')=>run(true,'GET','/verify/'+app,{},addr)[0];
try {
  assert.deepEqual(read('authorizations'),[]);
  assert.equal(read('config').settings.authorization_hours,24);
  assert.deepEqual(read('config').users,[]);
  // Migration must back up the legacy array exactly once and survive a second startup.
  // Freeze the pre-upgrade API key fixture independently of the current verifier.
  const legacyDigest='ffe054fe7ae0cb6dc65c3af9b61d5209f439851db43d0ba5997337df154668eb';
  write('config',[{digest:legacyDigest,name:'test',apps:['jellyfin']}]);
  initialize();
  const config=read('config');
  assert.deepEqual(read('config.pre-v1'),config.users);
  initialize();
  assert.deepEqual(read('config'),config);
  // Test both ends of each subnet, nearby nonmembers and address-family separation.
  process.env.PERMANENT_IPS=ip;
  assert.equal(verify(ip),204);
  assert.equal(verify(second),403);
  delete process.env.PERMANENT_IPS;
  write('config',{...config,permanent_ips:['192.0.2.64/26','2001:db8:1::/64',ip,'2001:db8::1']});
  for(const addr of [ip,'192.0.2.64','192.0.2.127','2001:db8:1::','2001:db8:1:0:ffff:ffff:ffff:ffff','2001:0db8::1'])
    assert.equal(verify(addr),204,addr);
  for(const addr of [second,'192.0.2.63','192.0.2.128','2001:db8:2::','::ffff:192.0.2.64'])
    assert.equal(verify(addr),403,addr);
  process.env.PERMANENT_IPS='192.0.2.2/32, 2001:db8::2/128, 198.51.100.0/24';
  assert.equal(verify(ip),403);
  assert.equal(verify(second),204);
  assert.equal(verify('2001:db8::2'),204);
  // Malformed environment overrides must fail validation before they can authorize a request.
  assert.equal(verify('198.51.100.42'),204);
  for(const cidr of ['192.0.2.0/33','::/129','::/-1','::/','::/01','::/64/2','::/1.5','bad/24','fe80::1%eth0/64']) {
    process.env.PERMANENT_IPS=cidr;
    assert.throws(effective,/Invalid permanent_ips/);
  }
  process.env.PERMANENT_IPS='';
  assert.equal(verify(ip),403);
  delete process.env.PERMANENT_IPS;
  write('config',{...config,permanent_ips:['192.0.2.1/99']});
  assert.throws(initialize,/Invalid permanent_ips/);
  write('config',config);
  assert.equal(verify(ip),403);
  // Advance time instead of waiting for an actual grant to expire.
  process.env.AUTHORIZATION_HOURS='2';
  assert.equal(knock(ip),200);
  assert.equal(read('authorizations')[0].until,now+7200000);
  now+=7200000;
  delete process.env.AUTHORIZATION_HOURS;
  process.env.LOCKOUT_MINUTES='0';
  assert.throws(effective);
  delete process.env.LOCKOUT_MINUTES;
  // Only the expected peer may supply the final forwarded address.
  assert.equal(client(ip,[second],ip),'');
  assert.equal(client(second,[second],ip+', '+second),second);
  assert.equal(verify(ip),403);
  assert.equal(knock(ip),200);
  assert.equal(verify(ip),204);
  assert.equal(verify(ip,'admin'),403);
  assert.equal(run(false,'GET','/verify/jellyfin',{},ip)[0],404);
  // Exercise renewal across restart, address replacement and key revocation.
  now+=21600000; assert.equal(knock(ip),200);
  now+=64800000; run=engine(()=>now); assert.equal(verify(ip),204);
  now+=21600000; assert.equal(verify(ip),403);
  assert.equal(knock(ip),200);assert.equal(knock(second),200);
  assert.equal(verify(ip),403);assert.equal(verify(second),204);
  // Only a successful check-in can consume a pending device command.
  const events = [];
  const c3 = 'c3-v1;0.3.1;3600;-75;1;auto;off;plain;fedcba9876543210';
  const checkIn = (addr, info = c3) => run(false,'POST','/api/v1/knock',
    {authorization:'Bearer '+token, 'x-knock-device':info},addr);
  run = engine(()=>now, undefined, undefined, (...args)=>events.push(args[3]));
  checkIn(second);
  now += 5 * 60000;
  checkIn(second);
  assert.equal(events.at(-1).routine, true);
  now += 15 * 60000;
  checkIn(ip);
  assert.match(events.at(-1).method, /Check-ins resumed/);
  assert.match(events.at(-1).method, /IP address changed/);
  assert.equal(events.at(-1).gapMs, 900000);
  assert.equal(events.at(-1).previousIp, second);
  const queued = read('config');
  const owner = queued.users.find(k=>k.name==='test');
  owner.command = {action:'restart',revision:owner.revision,id:'sample',until:now+5000};
  write('config',queued);
  const paused = engine(()=>now,undefined,()=>({paused:true}));
  assert.equal(paused(false,'POST','/api/v1/knock',{authorization:'Bearer '+token,'x-knock-device':c3},ip)[0],403);
  assert.equal(checkIn(ip,'malformed')[1].command,undefined);
  assert.equal(checkIn(ip)[1].command,'restart');
  run = engine(()=>now);
  assert.equal(checkIn(ip)[1].command,undefined);
  run = engine(()=>now, undefined, undefined, (...args)=>events.push(args[3]));
  const sleeping = c3 + ';4';
  const wake = checkIn(ip,sleeping)[1].wakeSeconds;
  assert.ok(wake > 900 && wake <= 14400);
  now += wake * 1000;
  checkIn(ip,sleeping);
  assert.equal(events.at(-1).routine, true);
  now += wake * 1000 + 600000;
  checkIn(ip,sleeping);
  assert.match(events.at(-1).method, /Check-ins resumed/);
  owner.command.id = 'expired';
  write('config',queued);
  now += 6000;
  assert.equal(checkIn(ip)[1].command,undefined);
  manage('revoke','test',[]); assert.equal(verify(second),403);
  assert.equal(verify(ip),403);
  // Once the failed-attempt window expires, authentication can be tried again.
  for(let i=0;i<7;i++)assert.equal(knock(ip),i===6?429:401);
  now+=900000; assert.equal(knock(ip),401);
  write('config',{version:99});
  assert.throws(initialize);
  assert.equal(read('config').version,99);
  console.log('Checks passed');
} finally {fs.rmSync(process.env.DATA_DIR,{recursive:true});}
