'use strict';
const fs=require('node:fs'), path=require('node:path');
const core=()=>require('./app');
const file=()=>path.join(core().dir,'GeoLite2-Country-CSV.zip');
let reader,loaded=false,busy=false;
const day=86400000;
const {inflateRawSync,crc32}=require('node:zlib');
const {isIP}=require('node:net');
const {Worker,isMainThread,parentPort,workerData}=require('node:worker_threads');

// Read only the three fixed CSV members. Never extract paths from an upload.
function member(bytes,filename) {
  const end=bytes.lastIndexOf(Buffer.from('504b0506','hex'));
  if(end<0||bytes.readUInt16LE(end+10)>64)throw Error('Invalid ZIP');
  let pos=bytes.readUInt32LE(end+16);
  for(let i=0;i<bytes.readUInt16LE(end+10);i++){
    if(bytes.readUInt32LE(pos)!==0x02014b50)throw Error('Invalid directory');
    const len=bytes.readUInt16LE(pos+28);
    const name=bytes.toString('utf8',pos+46,pos+46+len);
    if(name.split('/').at(-1)==='GeoLite2-Country-'+filename+'.csv'){
      const local=bytes.readUInt32LE(pos+42);
      if(bytes.readUInt32LE(local)!==0x04034b50)throw Error('Invalid file');
      const start=local+30+bytes.readUInt16LE(local+26)+bytes.readUInt16LE(local+28);
      const packed=bytes.subarray(start,start+bytes.readUInt32LE(pos+20));
      const method=bytes.readUInt16LE(pos+10);
      if(method!==0&&method!==8)throw Error('Unsupported compression');
      const raw=method===8?inflateRawSync(packed,{maxOutputLength:64000000}):packed;
      if(raw.length!==bytes.readUInt32LE(pos+24)||crc32(raw)!==bytes.readUInt32LE(pos+16))throw Error('Invalid checksum');
      return raw.toString().trim().split(/\r?\n/);
    }
    pos+=46+len+bytes.readUInt16LE(pos+30)+bytes.readUInt16LE(pos+32);
  }
  throw Error('Missing CSV');
}
function number(ip){
  if(!ip.includes(':'))return BigInt(ip.split('.').reduce((v,x)=>v*256+Number(x),0));
  if(ip.includes('.')){
    const prefix=ip.slice(0,ip.lastIndexOf(':')+1);
    const v=Number(number(ip.slice(prefix.length)));
    ip=prefix+(v>>>16).toString(16)+':'+(v&65535).toString(16);
  }
  const [left,right]=ip.split('::');
  const a=left?left.split(':'):[],b=right?right.split(':'):[];
  return BigInt('0x'+[...a,...Array(8-a.length-b.length).fill('0'),...b].map(x=>x.padStart(4,'0')).join(''));
}
function parse(bytes){
  const locations=member(bytes,'Locations-en'),codes=new Map();
  if(!locations.shift().includes('country_iso_code'))throw Error('Invalid locations');
  for(const line of locations){
    const [id,,,,iso]=line.split(',');
    if(/^[A-Z]{2}$/.test(iso))codes.set(id,iso);
  }
  const result={};
  for(const family of [4,6]){
    const lines=member(bytes,'Blocks-IPv'+family);
    if(!lines.shift().startsWith('network,geoname_id,'))throw Error('Invalid blocks');
    const ranges=[];
    for(const line of lines){
      const [cidr,id]=line.split(',',2),[ip,bits]=cidr.split('/');
      const size=family===4?32:128;
      if(isIP(ip)!==family||!/^\d+$/.test(bits)||+bits>size)throw Error('Invalid CIDR');
      if(!codes.has(id))continue;
      const lo=number(ip),width=1n<<BigInt(size-Number(bits));
      if(lo%width)throw Error('Misaligned range');
      const last=ranges.at(-1);
      if(last&&last.hi>=lo)throw Error('Unsorted or overlapping ranges');
      if(last&&last.hi+1n===lo&&last.code===codes.get(id))last.hi+=width;
      else ranges.push({lo,hi:lo+width-1n,code:codes.get(id)});
    }
    if(!ranges.length)throw Error('Missing country records');
    result[family]=ranges;
  }
  return result;
}
if(!isMainThread&&workerData?.geo)parentPort.postMessage(parse(Buffer.from(workerData.geo)));
function validate(bytes){
  return new Promise((resolve,reject)=>{
    const worker=new Worker(__filename,{workerData:{geo:bytes},resourceLimits:{maxOldGenerationSizeMb:384}});
    const timer=setTimeout(()=>worker.terminate(),60000);
    worker.once('message',resolve);
    worker.once('error',reject);
    worker.once('exit',()=>{clearTimeout(timer);reject(Error('Invalid country data'));});
  });
}
function lookup(ip){
  const ranges=reader[isIP(ip)],value=number(ip);
  let a=0,b=ranges.length-1;
  while(a<=b){
    const i=(a+b)>>>1,r=ranges[i];
    if(value<r.lo)b=i-1;
    else if(value>r.hi)a=i+1;
    else return r.code;
  }
  return null;
}

function load() {
  if(loaded)return;
  loaded=true;
  if(fs.existsSync(file())) {
    try {reader=parse(fs.readFileSync(file()));}
    catch {console.warn('Cannot read GeoLite2 Country database');}
  }
}
function country(ip) {
  load();
  try{return reader?lookup(ip):null;}catch{return null;}
}
function status() {
  load();
  const {account,automatic,last,error}=core().read('geo-settings',{});
  return {account,automatic,last,error,busy,build:reader?fs.statSync(file()).mtimeMs:null};
}
async function upload(bytes){
  if(busy)throw Error('Busy');
  busy=true;
  try{await install(bytes);}finally{busy=false;}
}
async function install(bytes) {
  if(bytes.length>16000000)throw Error('Too large');
  const db=await validate(bytes);
  const tmp=file()+'.tmp';
  fs.writeFileSync(tmp,bytes,{mode:0o600,flush:true});
  fs.renameSync(tmp,file());
  reader=db; loaded=true;
}
async function download(config) {
  const signal=AbortSignal.timeout(60000);
  const headers={Authorization:'Basic '+Buffer.from(config.account+':'+config.secret).toString('base64')};
  let res=await fetch('https://download.maxmind.com/geoip/databases/GeoLite2-Country-CSV/download?suffix=zip',
    {signal,headers,redirect:'manual'});
  if([301,302,303,307,308].includes(res.status)) {
    const url=new URL(res.headers.get('location'));
    if(url.origin!=='https://mm-prod-geoip-databases.a2649acb697e2c09b632799562c076f2.r2.cloudflarestorage.com')
      throw Error('Unexpected redirect');
    res=await fetch(url,{signal,redirect:'error'});
  }
  if(!res.ok)throw Error('Download failed');
  const chunks=[];
  let size=0;
  for await(const part of res.body){
    if((size+=part.length)>16000000)throw Error('Too large');
    chunks.push(part);
  }
  return Buffer.concat(chunks);
}
async function update(manual=false) {
  const config=core().read('geo-settings',{});
  if(!manual&&(!config.automatic||Date.now()-(config.last||0)<day))return;
  if(busy||!config.secret)throw Error('Unavailable');
  busy=true;
  try {
    await install(await download(config));
    config.error=false;
  } catch(e){config.error=true;throw e;}
  finally {busy=false;config.last=Date.now();core().write('geo-settings',config);}
}
function start(){
  const tick=()=>update().catch(()=>console.warn('GeoIP update failed'));
  tick();setInterval(tick,3600000).unref();
}
module.exports={start,status,country,update,install:upload};
