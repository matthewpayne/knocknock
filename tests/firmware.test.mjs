// SPDX-License-Identifier: MIT
// Exercise the actual image when present. CI requires packaged firmware in Docker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {inspect, nextSlot, execute, recommendation, verifyImage} from '../public/js/firmware.mjs';

const read = name=>fs.readFileSync(new URL('../firmware/dist/'+name,import.meta.url));
const hash = data=>createHash('sha256').update(data).digest('hex');
const meta = data=>({size:data.length,sha256:hash(data)});
let manifest,factory,update;
if (fs.existsSync(new URL('../firmware/dist/manifest.json',import.meta.url))) {
  manifest = JSON.parse(read('manifest.json'));
  factory = read('factory.bin');
  update = read('update.bin');
} else {
  assert.ok(!process.env.REQUIRE_FIRMWARE,'Firmware package missing from image');
  factory = Buffer.alloc(0x50000,255);
  for (const offset of [0,0x10000]) {
    factory[offset] = 0xe9;
    factory.writeUInt16LE(5,offset+12);
  }
  factory.writeUInt16LE(0x50aa,0x8000);
  factory.write('01000000ffffffffffffffffffffffffffffffffffffffffffffffff9a984347',0xe000,'hex');
  factory.write('Knocknock companion %s KNOCK/1 HELLO',0x11000);
  update = factory.subarray(0x10000);
  manifest = {board:'esp32-c3-supermini',chip:'ESP32-C3',flash:'4MB',version:'1.0.0',
    partitionHash:hash(factory.subarray(0x8000,0x8c00)),factory:meta(factory),update:meta(update)};
}
await verifyImage(manifest,'factory',factory);
await verifyImage(manifest,'update',update);
const bad = Buffer.from(update);
bad[123] ^= 1;
await assert.rejects(verifyImage(manifest,'update',bad),/verification/);
await assert.rejects(verifyImage(manifest,'factory',update),/verification/);
const flash = Buffer.alloc(0x400000,255), writes = [];
const commands = [];
const loader = {
  IS_STUB:false, ESP_SPI_ATTACH:13,
  chip:{CHIP_NAME:'ESP32-C3',readMac:async()=>'demo',getChipRevision:async()=>4},
  getSecurityInfo:async()=>({chipId:5,flashCryptCnt:0,parsedFlags:{},keyPurposes:[0,0,0,0,8]}),
  detectFlashSize:async()=>'4MB',
  flashMd5sum:async(at,size)=>createHash('md5').update(flash.subarray(at,at+size)).digest('hex'),
  async checkCommand(_,op,data,chk,len) {
    if (op===14) {
      assert.equal(len,64);
      const start=Buffer.from(data).readUInt32LE();
      return flash.subarray(start,start+64);
    }
    commands.push([op,data.length]);
  },
  async writeFlash(options) {
    assert.equal(options.eraseAll,false);
    const [{address,data}] = options.fileArray;
    writes.push(address);
    flash.set(data,address);
    options.reportProgress?.(0,data.length,data.length);
  },
};
for (const overrides of [
  {chip:{CHIP_NAME:'ESP32-S3'}}, {secureDownloadMode:true}, {IS_STUB:true}, {syncStubDetected:true},
  {detectFlashSize:async()=>'8MB'},
  {getSecurityInfo:async()=>({chipId:5,flashCryptCnt:1,parsedFlags:{}})},
  {getSecurityInfo:async()=>({chipId:5,flashCryptCnt:0,parsedFlags:{SECURE_BOOT_EN:true}})},
]) await assert.rejects(inspect({...loader,...overrides},manifest));
commands.length=0;
const blank=await inspect(loader,manifest);
assert.equal(blank.kind,'blank');
assert.deepEqual(commands,[[13,8],[11,24]]);
assert.equal(loader.FLASH_WRITE_SIZE,1024);
flash[0x50000]=0;
const residual=await inspect(loader,manifest);
assert.equal(residual.kind,'residual');
assert.match(residual.detail,/0x50000/);
assert.equal(recommendation(residual),'Erase and install');
const run=(info,action,image,device=loader)=>execute(device,info,action,manifest,image,()=>{});
await assert.rejects(run(residual,'install',factory),/Unsafe/);
await assert.rejects(run(residual,'update',update),/Unsafe/);
await assert.rejects(run(residual,'replace',bad),/verification/);
await assert.rejects(run({...residual,mac:'different'},'erase'),/changed/);
flash[0]=0;
assert.equal((await inspect(loader,manifest)).kind,'unknown');
assert.deepEqual(writes,[]);
await assert.rejects(run(residual,'replace',factory,{...loader,writeFlash:async()=>{}}),/Erase verification/);
await run(residual,'erase');
assert.ok(flash.every(b=>b===255));
flash[0x50000]=0;
await run(residual,'replace',factory);
assert.ok(flash.subarray(factory.length).every(b=>b===255));
writes.length=0;
flash.fill(0x5a,0x9000,0xe000);
const preserved=Buffer.from(flash.subarray(0,0xe000));
const first=await inspect(loader,manifest);
assert.equal(first.kind,'known');
assert.equal(first.configured,true);
assert.equal(first.plan.current,0x10000);
if (manifest.version==='0.8.0') assert.equal(first.installed,manifest.version);
assert.match(recommendation({...first,installed:manifest.version}),/Reinstall/);
assert.match(recommendation({...first,installed:'0.1.0'}),/Update/);
assert.match(recommendation({...first,installed:'10.1.0'}),/Downgrade/);
await assert.rejects(run(first,'update',update,{...loader,writeFlash:async()=>{throw Error('Verification failed');}}),/Verification/);
assert.deepEqual(writes,[]);
await run(first,'update',update);
const other=await inspect(loader,manifest);
assert.equal(other.plan.current,0x1f0000);
await run(other,'update',update);
assert.deepEqual(writes,[0x1f0000,0xf000,0x10000,0xe000]);
assert.deepEqual(flash.subarray(0,0xe000),preserved);
assert.equal(nextSlot(flash.subarray(0xe000,0x10000)).current,0x10000);
flash[0x10000]=0;
assert.equal((await inspect(loader,manifest)).kind,'unknown');
flash[0xe01c]^=1;
assert.match((await inspect(loader,manifest)).detail,/inconsistent/);
flash[0x8000]^=1;
assert.equal((await inspect(loader,manifest)).kind,'unknown');
console.log('USB firmware checks passed for',manifest.version);
