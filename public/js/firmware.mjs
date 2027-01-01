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

// ROM commands use little-endian words. No RAM helper is required on C3.
function words(...values) {
  const data = new Uint8Array(values.length*4);
  values.forEach((n,i)=>view(data).setUint32(i*4,n,true));
  return data;
}

async function readRom(loader,address,length,progress=()=>{}) {
  const bytes = new Uint8Array(length);
  for (let i=0;i<length;i+=64) {
    const n = Math.min(64,length-i);
    const block = await loader.checkCommand('read flash',0x0e,words(address+i,n),0,64);
    requireThat(block.length === 64,'Incomplete ROM flash read.');
    bytes.set(block.subarray(0,n),i);
    if (!(i%4096)) progress('Identifying installed firmware',100*i/length);
  }
  return bytes;
}

// ROM MD5 of erased ranges, 4 KiB through 4 MiB. Stop after two occupied
// sectors instead of enumerating 1024 sectors on a populated device.
const capacity = 0x400000;
const erased = [
  '6ae59e64850377ee5470c854761551ea','84d04c9d6cc8ef35bf825d51a5277699',
  '92ab673d915a94dcf187720e8ac0d608','3df7b33399422731e8e5615785c0536d',
  'ecb99e6ffea7be1e5419350f725da86b','41d2e2c0c0edfccf76fa1c3e38bc1cf2',
  '09a1d434dbd7197e7c3af8a7c28ca38b','38eb11b49b828dc070270680a8a37845',
  '2fdd6851b32ae931637d4845c037b550','b23b5d09162b92c0284923a7f628d2a5',blank4MB,
];
async function empty(loader,address,size) {
  const digest = await loader.flashMd5sum(address,size);
  requireThat(/^[a-f0-9]{32}$/i.test(digest),'Invalid ROM checksum.');
  return digest.toLowerCase() === erased[Math.log2(size/sector)];
}

async function residual(loader,progress) {
  const occupied = [];
  async function scan(at,size) {
    if (occupied.length >= 2) return;
    progress('Checking for residual data at 0x'+at.toString(16),0);
    if (await empty(loader,at,size)) return;
    if (size===sector) occupied.push(at);
    else {
      await scan(at,size/2);
      await scan(at+size/2,size/2);
    }
  }
  await scan(0,capacity/2);
  await scan(capacity/2,capacity/2);
  requireThat(occupied.length,'Inconsistent flash checksums. Reconnect before retrying.');
  const at = occupied[0];
  if (occupied.length===1 && at>slots[0] && at!==slots[1]) {
    return {kind:'residual',detail:'Appears empty. Only one of 1,024 sectors contains data (0x'+
      at.toString(16)+'). Its origin is unknown.'};
  }
  return {kind:'unknown',detail:'Unrecognized flash contents. No safe in-place update was identified.'};
}

export async function inspect(loader,manifest,progress=()=>{}) {
  requireThat(loader.chip?.CHIP_NAME==='ESP32-C3' && !loader.secureDownloadMode &&
    !loader.IS_STUB && !loader.syncStubDetected,'Use an ESP32-C3 in normal ROM download mode.');
  const security = await loader.getSecurityInfo();
  requireThat(security.chipId===5 && security.flashCryptCnt===0 &&
    !security.parsedFlags.SECURE_BOOT_EN && !security.parsedFlags.SECURE_DOWNLOAD_ENABLE,
    'Protected boot or flash configuration detected. Use the original provisioning tools.');
  await loader.checkCommand('attach embedded flash',loader.ESP_SPI_ATTACH,words(0,0));
  requireThat(await loader.detectFlashSize()==='4MB','Only the 4 MB SuperMini build is supported.');
  await loader.checkCommand('set ROM flash geometry',0x0b,words(0,capacity,0x10000,sector,256,0xffff));
  loader.FLASH_WRITE_SIZE = 0x400;
  const mac = await loader.chip.readMac(loader);
  const revision = await loader.chip.getChipRevision(loader);
  const info = {mac,revision,key4:security.keyPurposes?.[4],version:manifest.version};
  progress('Checking all 4 MB of flash',0);
  if (await empty(loader,0,capacity)) return {...info,kind:'blank',detail:'All 1,024 sectors are blank.'};
  progress('Checking partition layout',0);
  if (await empty(loader,0x8000,sector)) return {...info,...await residual(loader,progress)};
  const table = await readRom(loader,0x8000,0xc00);
  if (await sha256(table)!==manifest.partitionHash) {
    return {...info,...await residual(loader,progress)};
  }
  const records = await readRom(loader,selector,2*sector);
  let plan;
  try { plan = nextSlot(records); }
  catch (error) { return {...info,kind:'unknown',detail:error.message}; }
  const header = await readRom(loader,plan.current,0x40000,progress);
  const text = new TextDecoder().decode(header);
  if (header[0]!==0xe9 || view(header).getUint16(12,true)!==5 ||
      !text.includes('Knocknock companion %s') || !text.includes('KNOCK/1 HELLO')) {
    return {...info,kind:'unknown',detail:'Could not identify the active Knocknock application.'};
  }
  const installed = /\0(\d+\.\d+\.\d+)\0+Knocknock\/ESP32\/settings\/v1/.exec(text)?.[1];
  const configured = !(await empty(loader,0x9000,sector)) || !(await empty(loader,0xa000,2*sector)) ||
    !(await empty(loader,0xc000,2*sector));
  return {...info,kind:'known',plan,installed,configured,
    detail:'Knocknock '+(installed || '(version unavailable)')+' detected. An in-place write preserves settings.'};
}

export function recommendation(info) {
  if (info.kind==='blank') return 'Install firmware';
  if (info.kind==='residual') return 'Erase and install';
  if (info.kind!=='known') return '';
  if (!info.installed) return 'Update (installed version unknown)';
  const old = info.installed.split('.').map(Number);
  const diff = info.version.split('.').map((n,i)=>Number(n)-old[i]).find(n=>n);
  return !diff ? 'Reinstall and keep settings' : diff>0 ? 'Update firmware' : 'Downgrade firmware';
}

// C3 ROM has no standalone chip-erase command. Write erased bytes using
// verified compressed ROM writes, then check the entire address space.
export async function erase(loader,progress) {
  const data = new Uint8Array(0x40000).fill(255);
  for (let address=0;address<capacity;address+=data.length) {
    progress('Erasing flash',100*address/capacity);
    await loader.writeFlash({fileArray:[{address,data}],flashSize:'keep',flashMode:'keep',
      flashFreq:'keep',eraseAll:false,compress:true});
  }
  progress('Verifying erased flash',0);
  requireThat(await empty(loader,0,capacity),'Erase verification failed. Installation stopped.');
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
    const check = await readRom(loader,plan.address,sector);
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

export async function execute(loader,info,action,manifest,bytes,progress) {
  const update = action==='update';
  const destructive = action==='replace' || action==='erase';
  requireThat(destructive || (action==='install' && info.kind==='blank') ||
    (update && info.kind==='known' && info.plan),'Unsafe operation for this board.');
  if (action!=='erase') await verifyImage(manifest,update?'update':'factory',bytes);
  requireThat(await loader.chip.readMac(loader)===info.mac,'Board changed. Inspect again.');
  if (destructive) await erase(loader,progress);
  if (action!=='erase') {
    progress('Writing and verifying firmware',0);
    await program(loader,bytes,update?info.plan:null,progress);
  }
}

async function manage(port,manual,progress,choose,started) {
  const manifest = await (await asset('manifest.json')).json();
  requireThat(manifest.board===board && manifest.chip==='ESP32-C3' && manifest.flash==='4MB' && /^\d+\.\d+\.\d+$/.test(manifest.version),'Invalid package.');
  const {ESPLoader,Transport} = await import('./esptool.mjs');
  const transport = new Transport(port);
  const loader = new ESPLoader({transport,baudrate:115200,romBaudrate:115200,
    terminal:{clean(){},write(){},writeLine(){}}});
  try {
    progress('Connecting to the ESP32 bootloader',0);
    await loader.detectChip(manual?'no_reset':'default_reset');
    progress('Checking hardware',0);
    const info = await inspect(loader,manifest,progress);
    const action = await choose(info);
    if (!action) return;
    progress('Checking firmware package',0);
    const file = action==='update'?'update.bin':'factory.bin';
    const bytes = action==='erase'?null:new Uint8Array(await (await asset(file)).arrayBuffer());
    await execute(loader,info,action,manifest,bytes,(label,n)=>{ started(); progress(label,n); });
    if (action==='erase') return {action,info};
    let reset = false;
    try { await loader.after('hard_reset'); reset = true; } catch { /* USB may re-enumerate. */ }
    return {action,info,reset};
  } finally {
    await transport.disconnect().catch(()=>{});
  }
}

function boardId(mac) { return mac.replaceAll(':','').toLowerCase(); }
function remembered(id) {
  try { return localStorage.getItem('knock-key4-'+id)==='confirmed'; }
  catch { return false; }
}

// Serial can disappear during reset. Only check public status lines, and
// never print or transmit serial data. A missing line isn't a failed write.
async function checkBoot(port,version,expectedId,checkOnly=false) {
  let pendingId;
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
        if (pendingId && line.trim()==='KNOCK/1 KEY4 confirmed') {
          try { localStorage.setItem('knock-key4-'+pendingId,'confirmed'); } catch { /* optional */ }
          return 'confirmed';
        }
        if (!line.startsWith('[Knocknock ') || (version && !line.startsWith('[Knocknock '+version+'] '))) continue;
        const id = /KEY4 confirmation required ([0-9a-f]{12})\s*$/.exec(line)?.[1];
        if (id) {
          if (checkOnly) return 'pending';
          if (pendingId) continue;
          if (expectedId && expectedId!==id) return 'locked';
          if (!remembered(id) && !confirm('Board '+id+' has a protected KEY4. Only continue if this key was dedicated to Knocknock. Use it to encrypt credentials and remember this board in this browser?')) return 'locked';
          clearTimeout(timeout);
          timeout=setTimeout(()=>reader.cancel().catch(()=>{}),6000);
          pendingId = id;
          const writer = port.writable.getWriter();
          try { await writer.write(new TextEncoder().encode('KNOCK/1 ENABLE-KEY4 '+id+'\n')); }
          finally { writer.releaseLock(); }
          continue;
        }
        if (/locked or invalid|Storage unavailable/.test(line)) return 'locked';
        if (line.includes('storage=hardware-key')) return 'encrypted';
        if (line.includes('storage=plaintext')) return 'plain';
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

const bootMessages = {
  pending:'A dedicated KEY4 needs confirmation. Continue only if this key belongs to Knocknock.',
  confirmed:'KEY4 confirmed. Check protection again after restart to verify storage.',
  encrypted:'Firmware started. Hardware credential protection is enabled.',
  plain:'Firmware started. Saved credentials are stored in plaintext.',
  locked:'Settings locked. Verify the dedicated hardware key before setup.',
  false:'Startup unconfirmed. Tap RESET and check credential protection below.',
};

// Both the authenticated portal and the local test page mount this same workflow.
export function mountInstaller(root,{local=false,close,finished}={}) {
  root.innerHTML = '<div id="usbMenu"><p>Close Serial Monitor and connect the board with a USB data cable. You’ll review the board before writing.</p>'+
    (local?'<p>For manual BOOT, hold BOOT, tap RESET, then release BOOT.</p>':'')+
    '<div class="actions"><button class="primary" id="usbInstall">'+(local?'Install or Update Firmware via USB':'Choose USB board')+'</button></div>'+
    '<details><summary>Advanced</summary>'+
    '<p>Hold BOOT, tap RESET and release BOOT if the board keeps reconnecting.</p>'+
    '<label><input type="checkbox" id="usbManual"> Connect without reset (manual BOOT)</label>'+
    '<div class="actions"><button id="usbScan">Inspect chip via USB</button>'+
    '<button id="usbKey">Check credential protection</button></div>'+
    '<p>Inspection is read-only. Check encryption after startup in normal mode.</p></details></div>';
  const find = s=>root.querySelector(s);
  const menu=find('#usbMenu'),manual=find('#usbManual');
  manual.checked=local;
  const dialog=local?document.createElement('dialog'):root.closest('dialog');
  if (local) {
    dialog.innerHTML='<div class="bar"><h2>USB firmware</h2><button>Close</button></div>';
    close=dialog.querySelector('button');
    close.onclick=()=>dialog.close();
    root.append(dialog);
  }
  const panel=document.createElement('div');
  (local?dialog:root).append(panel);
  panel.innerHTML='<p id="flashStatus" role="status"></p>'+
    '<progress id="flashProgress" max="100" hidden aria-label="Flash progress"></progress>'+
    '<div id="usbInfo"></div><div id="usbChoices"></div>';
  const bar=find('progress'),status=find('[role=status]');
  const choices=find('#usbChoices'),details=find('#usbInfo');
  const progress=(label,n)=>{
    status.textContent=label+(n?' · '+Math.floor(n)+'%':'…');
    bar.hidden=false;
    if (n) bar.value=n;
    else bar.removeAttribute('value');
  };
  function describe(info) {
    details.replaceChildren();
    const text=(tag,message,parent=details)=>{
      const el=document.createElement(tag);
      el.textContent=message;
      parent.append(el);
      return el;
    };
    text('strong',info.detail);
    text('p','ESP32-C3 · 4 MB · '+info.mac+' · Available '+info.version);
    const diagnostics=document.createElement('details');
    details.append(diagnostics);
    text('summary','Hardware and flash layout',diagnostics);
    text('p','Chip revision code '+info.revision+' · ROM download mode · 4,096-byte sectors',diagnostics);
    text('p',info.key4===8?'HMAC key in KEY4. Firmware checks protection and ownership before use.':
      info.key4===0?'No HMAC key detected in KEY4. Default settings may be stored in plaintext.':
      'Unknown or incompatible KEY4. Verify protection before setup.',diagnostics);
    if (info.plan) {
      text('p','Active slot 0x'+info.plan.current.toString(16)+' · Target 0x'+info.plan.target.toString(16)+
        ' · Settings area '+(info.configured?'contains data':'empty'),diagnostics);
    }
    if (recommendation(info)) text('p','Suggested action · '+recommendation(info));
  }
  function choose(info,inspectOnly) {
    bar.hidden=true;
    describe(info);
    if (inspectOnly) return null;
    status.textContent='Review this board before continuing';
    return new Promise(resolve=>{
      const label=recommendation(info);
      const needsErase=info.kind==='residual' || info.kind==='unknown';
      const normal=document.createElement('div');
      normal.className='actions';
      const eraseOptions=document.createElement(needsErase?'div':'details');
      eraseOptions.innerHTML=(needsErase?'':'<summary>Erase options</summary>')+
        '<p>Erasing deletes all firmware, credentials and settings. Hardware keys remain. Revoke unused API keys separately.</p>'+
        '<label><input type="checkbox"> I understand all flash data will be lost</label><div class="actions"></div>';
      choices.replaceChildren(normal,eraseOptions);
      const destructiveActions=eraseOptions.querySelector('.actions');
      const ack=eraseOptions.querySelector('input');
      const button=(target,name,action,destructive=false)=>{
        const b=document.createElement('button');
        b.type='button';
        b.textContent=name;
        if (destructive) {
          b.className='danger';
          b.disabled=true;
          ack.addEventListener('change',()=>{ b.disabled=!ack.checked; });
        } else if(action) b.className='primary';
        b.onclick=()=>{
          if (destructive && !ack.checked) return;
          const warning=destructive?'All firmware and settings will be deleted. ':
            action==='update' && (!info.installed || label.startsWith('Downgrade'))?
              'This may downgrade firmware and affect settings compatibility. ':'';
          if (!action || confirm(warning+name+' on '+info.mac+'?'+(action==='erase'?'':' Package '+info.version))) {
            choices.replaceChildren();
            resolve(action);
          }
        };
        target.append(b);
      };
      button(needsErase?destructiveActions:normal,'Cancel',null);
      if (!needsErase) button(normal,label,info.kind==='known'?'update':'install');
      button(destructiveActions,'Erase','erase',true);
      button(destructiveActions,info.kind==='known'?'Erase and reinstall':'Erase and install','replace',true);
    });
  }
  async function run(mode) {
    if (local && !dialog.open) dialog.showModal();
    if (!local) menu.hidden=true;
    choices.replaceChildren();
    dialog.scrollTop=0;
    const guard=e=>{e.preventDefault();e.returnValue='';};
    const controls=[...root.querySelectorAll('button,input'),close].filter(Boolean);
    root.parentElement.querySelector('#usbNext')?.replaceChildren();
    controls.forEach(c=>c.disabled=true);
    dialog?.addEventListener('cancel',guard);
    window.addEventListener('beforeunload',guard);
    details.replaceChildren();
    let writing=false, result;
    try {
      progress('Choose the Espressif USB port',0);
      const port=await navigator.serial.requestPort({filters:[{usbVendorId:0x303a,usbProductId:0x1001}]});
      if (mode==='check' || mode==='activate') {
        progress('Waiting for a status report in normal mode',0);
        const state=await checkBoot(port,null,null,mode==='check');
        status.textContent=bootMessages[state];
        if (state==='pending') {
          const activate=document.createElement('button');
          activate.textContent='Confirm dedicated KEY4';
          activate.onclick=()=>run('activate');
          choices.append(activate);
        }
        return;
      }
      result=await manage(port,manual.checked,progress,info=>choose(info,mode==='inspect'),()=>{writing=true;});
      if (!result) status.textContent=(mode==='inspect'?'Inspection complete. ':'Cancelled. ')+'No firmware written. Tap RESET to return to normal operation.';
      else if (result.action==='erase') status.textContent='Erase verified. Board left in download mode. Revoke unused API keys separately.';
      else {
        progress('Flash verified. Checking startup',100);
        const boot=result.reset && await checkBoot(port,result.info.version,boardId(result.info.mac));
        status.textContent='Flash verified. '+bootMessages[boot]+(result.action==='replace'?' Revoke unused API keys separately.':'');
      }
    } catch(error) {
      status.textContent=(writing?'Flash operation interrupted. Check the board before retrying. ':'No firmware written. ')+
        status.textContent+' · '+error.message;
    } finally {
      controls.forEach(c=>c.disabled=false);
      if (!local) menu.hidden=false;
      bar.hidden=true;
      dialog?.removeEventListener('cancel',guard);
      window.removeEventListener('beforeunload',guard);
    }
    if (result && result.action!=='erase') finished?.(result.action);
  }
  find('#usbInstall').onclick=()=>run('install');
  find('#usbScan').onclick=()=>run('inspect');
  find('#usbKey').onclick=()=>run('check');
  if (!navigator.serial || !globalThis.crypto?.subtle) {
    if (local) menu.append(status);
    status.textContent='Open in desktop Chrome or Edge over HTTPS or loopback.';
    menu.querySelectorAll('button').forEach(b=>b.disabled=true);
  }
}
