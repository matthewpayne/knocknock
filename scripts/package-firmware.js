// SPDX-License-Identifier: MIT
// Package only the pinned C3 build. Never copy device data or project credentials.
'use strict';
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const board = 'esp32-c3-supermini';
const root = path.join(__dirname,'../firmware');
const build = path.join(root,'esp32/.pio/build',board);
const output = path.join(root,'dist');
const version = /constexpr char VERSION\[\] = "(\d+\.\d+\.\d+)"/.exec(
  fs.readFileSync(path.join(root,'esp32/src/main.cpp'),'utf8'))?.[1];
const factory = fs.readFileSync(path.join(build,'firmware.factory.bin'));
const update = fs.readFileSync(path.join(build,'firmware.bin'));
const table = fs.readFileSync(path.join(build,'partitions.bin'));
assert.ok(version && update.includes(version+'\0') && update.includes('Knocknock companion %s'));
assert.ok(update.length <= 0x1e0000 && factory.subarray(0x10000).equals(update));
for (const image of [factory,update]) {
  assert.equal(image[0],0xe9);
  assert.equal(image.readUInt16LE(12),5,'Expected an ESP32-C3 image');
}
assert.ok(table.equals(factory.subarray(0x8000,0x8000+table.length)));
assert.ok(factory.subarray(0x9000,0xe000).every(v=>v===255),'NVS must be blank');
assert.equal(factory.readUInt32LE(0xe000),1);
assert.equal(factory.readUInt32LE(0xe01c),0x4743989a);
const entries = [[1,2,0x9000,0x5000],[1,0,0xe000,0x2000],[0,16,0x10000,0x1e0000],[0,17,0x1f0000,0x1e0000]];
entries.forEach(([type,sub,start,size],i)=>{
  const p = i*32;
  assert.equal(table.readUInt16LE(p),0x50aa);
  assert.deepEqual([table[p+2],table[p+3],table.readUInt32LE(p+4),table.readUInt32LE(p+8)],
    [type,sub,start,size],'Unexpected partition layout');
});
const hash = data => createHash('sha256').update(data).digest('hex');
const manifest = {board,version,chip:'ESP32-C3',flash:'4MB',partitionHash:hash(table)};
fs.mkdirSync(output,{recursive:true});
for (const [name,bytes] of Object.entries({factory,update})) {
  manifest[name] = {size:bytes.length,sha256:hash(bytes)};
  fs.writeFileSync(path.join(output,name+'.bin'),bytes);
}
fs.writeFileSync(path.join(output,'manifest.json'),JSON.stringify(manifest,null,2)+'\n');
console.log(manifest);
