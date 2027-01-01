// SPDX-License-Identifier: MIT
// This module is loaded on demand by the signed-in management portal only.
// Offsets correspond to pioarduino min_spiffs.csv on a 4 MiB ESP32-C3.
const slots = [0x10000, 0x1f0000], slotBytes = 0x1e0000;
const sector = 4096, selector = 0xe000;
const blank4MB = '2b7a70fa59f8173635bcbe956bad56c6'; // esptool's digest of 4 MiB of 0xff
const board = 'esp32-c3-supermini';
const view = bytes => new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
function requireThat(condition, message) {
  if (!condition) throw Error(message);
}
async function sha256(bytes) {
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    v=>v.toString(16).padStart(2,'0')).join('');
}

// ESP-IDF esp_ota_select_entry_t uses esp_rom_crc32_le(UINT32_MAX, &ota_seq, 4).
function sequenceCrc(seq) {
  let crc = 0;
  for (let i=0; i<32; ++i) {
    crc = (crc >>> 1) ^ (((crc ^ seq) & 1) ? 0xedb88320 : 0);
    seq >>>= 1;
  }
  return ~crc >>> 0;
}

/** Preserve the active selector sector until the new application verifies. */
export function nextSlot(bytes) {
  requireThat(bytes.length === 2*sector,'Could not read both boot records.');
  const data = view(bytes);
  let seq = 0, activeSector = -1;
  for (const pos of [0,sector]) {
    const number = data.getUint32(pos,true), state = data.getUint32(pos+24,true);
    if (number === 0xffffffff || number === 0 || state === 3 || state === 4) continue;
    requireThat(sequenceCrc(number) === data.getUint32(pos+28,true) &&
      (state === 2 || state === 0xffffffff) && number !== seq,
      'Boot records are inconsistent or an update is unconfirmed. Use local maintenance.');
    if (number > seq) { seq = number; activeSector = pos; }
  }
  requireThat(activeSector >= 0 && seq < 0xfffffffe,'No supported active application. Update through local setup.');
  const record = new Uint8Array(sector).fill(255);
  view(record).setUint32(0,seq+1,true);
  view(record).setUint32(28,sequenceCrc(seq+1),true);
  return {current:slots[(seq-1)%2], target:slots[seq%2], address:selector + sector - activeSector, record};
}

export async function verifyImage(manifest,mode,bytes) {
  requireThat(manifest.board === board && manifest.chip === 'ESP32-C3' && manifest.flash === '4MB' &&
    /^\d+\.\d+\.\d+$/.test(manifest.version) && ['factory','update'].includes(mode),'Unsupported firmware package.');
  const file = manifest[mode], start = mode === 'factory' ? slots[0] : 0;
  requireThat(bytes.length === file.size && bytes.length > start+0x1000 && bytes.length <= start+slotBytes &&
    bytes[0] === 0xe9 && view(bytes).getUint16(12,true) === 5 &&
    bytes[start] === 0xe9 && view(bytes).getUint16(start+12,true) === 5 &&
    await sha256(bytes) === file.sha256,'Firmware verification failed. Refresh the portal and retry.');
  if (mode === 'factory') {
    requireThat(await sha256(bytes.subarray(0x8000,0x8c00)) === manifest.partitionHash &&
      bytes.subarray(0x9000,selector).every(b=>b===255) &&
      await sha256(bytes.subarray(start)) === manifest.update.sha256,'Unexpected factory image layout.');
  }
}

export async function inspect(loader,manifest,mode) {
  requireThat(loader.chip?.CHIP_NAME === 'ESP32-C3' && !loader.secureDownloadMode &&
    (mode === 'factory' ? !loader.IS_STUB && !loader.syncStubDetected : loader.IS_STUB),
    'This installer requires an ESP32-C3 in normal download mode.');
  const security = await loader.getSecurityInfo();
  requireThat(security.chipId === 5 && security.flashCryptCnt === 0 &&
    !security.parsedFlags.SECURE_BOOT_EN && !security.parsedFlags.SECURE_DOWNLOAD_ENABLE,
    'Protected boot or flash configuration detected. Use the original provisioning tools.');
  if (mode === 'factory') {
    // C3 ROM SPI_ATTACH includes a second, reserved word that the stub omits.
    await loader.checkCommand('attach embedded flash', loader.ESP_SPI_ATTACH, new Uint8Array(8));
  }
  requireThat(await loader.detectFlashSize() === '4MB','Only the 4 MB SuperMini build is supported.');
  const mac = await loader.chip.readMac(loader);
  if (mode === 'factory') {
    // SPI_SET_PARAMS configures volatile ROM flash geometry, before checking all 4 MB.
    const params = new Uint8Array(24);
    [0, 0x400000, 0x10000, sector, 256, 0xffff].forEach((n,i)=>view(params).setUint32(i*4,n,true));
    await loader.checkCommand('set ROM flash geometry', 0x0b, params);
    loader.FLASH_WRITE_SIZE = 0x400;
    requireThat((await loader.flashMd5sum(0,0x400000)).toLowerCase() === blank4MB,
      'Flash is not blank. Use Update for a Knocknock board. Other firmware requires manual setup.');
    return {mac};
  }
  requireThat(mode === 'update' && await sha256(await loader.readFlash(0x8000,0xc00)) === manifest.partitionHash,
    'Partition layout differs. No changes made. Use local maintenance.');
  const plan = nextSlot(await loader.readFlash(selector,2*sector));
  const header = await loader.readFlash(plan.current,0x40000);
  const text = new TextDecoder().decode(header);
  requireThat(header[0] === 0xe9 && view(header).getUint16(12,true) === 5 &&
    text.includes('Knocknock companion %s') && text.includes('KNOCK/1 HELLO'),
    'Could not identify the active Knocknock application. No changes made.');
  return {mac,plan};
}

// esptool-js verifies each write against the chip before resolving writeFlash.
// Verify the selector separately, and never include NVS or the running slot in an update.
export async function program(loader,bytes,plan,progress) {
  const write = (address,data,notify) => loader.writeFlash({
    fileArray:[{address,data}],flashSize:'keep',flashMode:'keep',flashFreq:'keep',
    eraseAll:false,compress:true,reportProgress:(_,done,total)=>notify(done/total),
  });
  await write(plan ? plan.target : 0, bytes, value=>progress('Writing and verifying firmware',value*95));
  if (plan) {
    progress('Activating verified application',96);
    await write(plan.address,plan.record,()=>{});
    const check = await loader.readFlash(plan.address,sector);
    requireThat(check.length === sector && plan.record.every((v,i)=>check[i]===v),'Boot record verification failed.');
  }
  progress('Firmware verified',100);
}

async function asset(name) {
  const res = await fetch('/firmware/'+name,{cache:'no-store',redirect:'error'});
  requireThat(res.status !== 401,'Sign in again before installing firmware.');
  requireThat(res.ok,'Firmware is missing from this build. Deploy a firmware-enabled image.');
  return res;
}

// A board placed in download mode with BOOT must stay there during sync.
export async function connectBoard(loader,manual,progress,mode) {
  progress('Connecting to the ESP32 bootloader',0);
  const reset = manual ? 'no_reset' : 'default_reset';
  // Factory images need only ROM commands. Updates need the stub for readFlash.
  if (mode === 'factory') await loader.detectChip(reset);
  else await loader.main(reset);
}

/** Keep the same serial handle from detection through explicit confirmation. */
export async function install(port,mode,progress,approve,manual=false) {
  progress('Checking the firmware package',0);
  const manifest = await (await asset('manifest.json')).json();
  const bytes = new Uint8Array(await (await asset(mode+'.bin')).arrayBuffer());
  await verifyImage(manifest,mode,bytes);
  const {ESPLoader,Transport} = await import('./esptool.mjs');
  const transport = new Transport(port);
  const loader = new ESPLoader({transport,baudrate:115200,romBaudrate:115200,
    terminal:{clean(){},write(){},writeLine(line){
      if (line === "Uploading stub...") progress("Uploading the USB helper to RAM",0);
      if (line === "Running stub...") progress("Starting the USB helper",0);
      if (line === "Stub running...") progress("Connecting to flash memory",0);
    }}});
  let connected = false, written = false, reset = false;
  try {
    await connectBoard(loader,manual,progress,mode);
    connected = true;
    progress('Checking hardware and flash layout',0);
    const {mac,plan} = await inspect(loader,manifest,mode);
    if (!approve({mac,version:manifest.version})) return null;
    await program(loader,bytes,plan,progress);
    written = true;
  } finally {
    if (connected && (written || mode !== 'factory')) {
      try { await loader.after('hard_reset'); reset = true; } catch { /* USB may re-enumerate. */ }
    }
    await transport.disconnect().catch(()=>{});
  }
  return {version:manifest.version,written,reset};
}

// Serial can disappear during reset. Only check public status lines, and
// never print or transmit serial data. A missing line isn't a failed write.
export async function checkBoot(port,version) {
  await new Promise(resolve=>setTimeout(resolve,1500));
  let reader, timeout;
  try {
    await port.open({baudRate:115200});
    reader = port.readable.getReader();
    timeout = setTimeout(()=>reader.cancel().catch(()=>{}),15000);
    let buffer = '';
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      const lines = (buffer + new TextDecoder().decode(value)).split('\n');
      buffer = lines.pop().slice(-512);
      for (const line of lines) {
        if (line.startsWith('[Knocknock ' + version + '] ')) {
          return /locked or invalid|Storage unavailable/.test(line) ? 'locked' : 'started';
        }
      }
    }
  } catch { /* Some drivers assign a different port after reset. */ }
  finally {
    clearTimeout(timeout);
    if (reader) {
      await reader.cancel().catch(()=>{});
      reader.releaseLock();
    }
    await port.close().catch(()=>{});
  }
  return false;
}
