// SPDX-License-Identifier: MIT
// Exercise the actual image when present. CI requires packaged firmware in Docker.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {connectBoard, inspect, nextSlot, program, verifyImage} from '../public/js/firmware.mjs';

for (const [manual,expected] of [[false,'default_reset'],[true,'no_reset']]) {
  const attempts = [];
  const loader = {main: async mode => { attempts.push(mode); throw new Error('Guru Meditation Error'); }};
  await assert.rejects(connectBoard(loader,manual,()=>{},'update'),/Guru Meditation/);
  loader.detectChip = async reset => attempts.push(reset);
  await connectBoard(loader,manual,()=>{},'factory');
  assert.deepEqual(attempts,[expected,expected]);
}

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
const loader = {
  IS_STUB:true, chip:{CHIP_NAME:'ESP32-C3',readMac:async()=>'demo'},
  getSecurityInfo:async()=>({chipId:5,flashCryptCnt:0,parsedFlags:{}}),
  detectFlashSize:async()=>'4MB',
  flashMd5sum:async(at,size)=>createHash('md5').update(flash.subarray(at,at+size)).digest('hex'),
  readFlash:async(at,size)=>flash.subarray(at,at+size),
  async writeFlash(options) {
    assert.equal(options.eraseAll,false);
    const [{address,data}] = options.fileArray;
    writes.push(address);
    flash.set(data,address);
    options.reportProgress(0,data.length,data.length);
  },
};
const commands = [];
const rom = {...loader,IS_STUB:false,ESP_SPI_ATTACH:13,checkCommand:async (_,op,data)=>commands.push([op,data.length])};
await assert.rejects(inspect(rom,manifest,'update'));
for (const overrides of [
  {chip:{CHIP_NAME:'ESP32-S3'}}, {secureDownloadMode:true}, {IS_STUB:true}, {syncStubDetected:true},
  {detectFlashSize:async()=>'8MB'},
  {getSecurityInfo:async()=>({chipId:5,flashCryptCnt:1,parsedFlags:{}})},
  {getSecurityInfo:async()=>({chipId:5,flashCryptCnt:0,parsedFlags:{SECURE_BOOT_EN:true}})},
]) await assert.rejects(inspect({...rom,...overrides},manifest,'factory'));
assert.deepEqual(writes,[]);
commands.length = 0;
await inspect(rom,manifest,'factory');
assert.deepEqual(commands,[[13,8],[11,24]]);
assert.equal(rom.FLASH_WRITE_SIZE,1024);
await program(rom,factory,null,()=>{});
await assert.rejects(inspect(rom,manifest,'factory'),/not blank/);
flash.fill(0x5a,0x9000,0xe000);
const preserved = Buffer.from(flash.subarray(0,0xe000));
const {plan} = await inspect(loader,manifest,'update');
assert.equal(plan.current,0x10000);
const fail = {...loader,writeFlash:async()=>{throw Error('Verification failed');}};
await assert.rejects(program(fail,update,plan,()=>{}),/Verification/);
assert.deepEqual(writes,[0]);
await program(loader,update,plan,()=>{});
const other = await inspect(loader,manifest,'update');
assert.equal(other.plan.current,0x1f0000);
await program(loader,update,other.plan,()=>{});
assert.deepEqual(writes,[0,0x1f0000,0xf000,0x10000,0xe000]);
assert.deepEqual(flash.subarray(0,0xe000),preserved);
assert.equal(nextSlot(flash.subarray(0xe000,0x10000)).current,0x10000);
flash[0x10000]=0;
await assert.rejects(inspect(loader,manifest,'update'),/identify/);
flash[0xe01c]^=1;
await assert.rejects(inspect(loader,manifest,'update'),/inconsistent/);
flash[0x8000]^=1;
await assert.rejects(inspect(loader,manifest,'update'),/layout/);
console.log('USB firmware checks passed for',manifest.version);
