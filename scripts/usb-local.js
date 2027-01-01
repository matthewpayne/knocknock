// SPDX-License-Identifier: MIT
// Local-only developer harness. Serve only the USB installer and packaged images.
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const root = path.resolve(__dirname,'..');
const files = new Map([
  ['/style.css','public/css/style.css'],
  ['/firmware/installer.mjs','public/js/firmware.mjs'],
  ['/firmware/esptool.mjs',require.resolve('@espressif/esptool-js/bundle.js')],
  ...['manifest.json','factory.bin','update.bin'].map(f=>['/firmware/'+f,'firmware/dist/'+f]),
]);
for (const file of files.values()) fs.accessSync(path.resolve(root,file));
const page = `<!doctype html><meta charset="utf-8"><title>Knocknock · Local USB test</title>
<link rel="stylesheet" href="/style.css"><main><h1>Knocknock · Local USB test</h1>
<section><h2>ESP32-C3 SuperMini · 4 MB</h2>
<p id="version">Loading installer…</p><div id="manager"></div></section></main>
<script type="module">
import {mountInstaller} from '/firmware/installer.mjs';
const meta=await (await fetch('/firmware/manifest.json')).json();
document.getElementById('version').textContent='Local firmware '+meta.version;
mountInstaller(document.getElementById('manager'),{local:true});
</script>`;
const port=Number(process.env.KNOCK_USB_PORT || 8787);
const host='127.0.0.1:'+port;
const server=http.createServer((req,res)=>{
 res.setHeader('Cache-Control','no-store');
 res.setHeader('X-Frame-Options','DENY');
 res.setHeader('Cross-Origin-Resource-Policy','same-origin');
 if(req.headers.host!==host || req.method!=='GET'){res.writeHead(403).end();return;}
 if(req.url==='/'){res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(page);return;}
 const file=files.get(req.url);
 if(!file){res.writeHead(404).end();return;}
 fs.readFile(path.resolve(root,file),(err,data)=>{
  if(err){res.writeHead(404).end();return;}
  const type={'.css':'text/css','.mjs':'text/javascript','.js':'text/javascript','.json':'application/json'};
  res.writeHead(200,{'Content-Type':type[path.extname(file)]||'application/octet-stream'}).end(data);
 });
});
server.listen(port,'127.0.0.1',()=>console.log('http://'+host+'  (Ctrl+C to stop)'));
module.exports=server;

