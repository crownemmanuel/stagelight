#!/usr/bin/env node
// Hog capture: a small dev webpage, never shipped in the app (scripts/ is not bundled). Its main job: labelled photos of the
// Hog's DMX output screen, saved in order to hog-photos/ (index.json + images) for an agent to read. It can also listen to the Art-Net DMX the
// Hog sends and saves labelled snapshots ("2305 fog on") to hog-captures.json, so an agent can read which values make a
// fixture do what. Reads the show read-only to name fixtures. Sends nothing.
//   node scripts/hog-capture.mjs [--port 1499] [--lan] [--photos <dir>] [--show <show.json>] [--out <hog-captures.json>]
//   --lan also serves it on this Mac's network address, so a phone on the same network can take and upload the photos.
// Then open http://127.0.0.1:1499
import http from 'node:http';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Capture} from './hog-capture-lib.mjs';import {migrate} from '../engine/model.mjs';

const arg=(name,d)=>{const i=process.argv.indexOf('--'+name);return i>0?process.argv[i+1]:d};
const appData=path.join(os.homedir(),'Library/Application Support/org.salvation.stagelight');
const showFile=arg('show',path.join(appData,'show.json')),out=arg('out',path.join(appData,'hog-captures.json')),port=+arg('port',1499),lan=process.argv.includes('--lan');
const photosDir=arg('photos',path.join(appData,'hog-photos')),indexFile=path.join(photosDir,'index.json');fs.mkdirSync(photosDir,{recursive:true});
const EXT={'image/jpeg':'jpg','image/png':'png','image/heic':'heic','image/heif':'heif','image/webp':'webp'};
const readIndex=()=>{try{return JSON.parse(fs.readFileSync(indexFile,'utf8')).photos??[]}catch{return []}};
const writeIndex=photos=>fs.writeFileSync(indexFile,JSON.stringify({about:'Photos of the Hog DMX output screen, in the order taken, with the operator\'s label for each (scripts/hog-capture.mjs).',photos},null,1));
const slug=t=>t.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,50)||'photo';
const raw=(req,max=40e6)=>new Promise((resolve,reject)=>{const parts=[];let n=0;req.on('data',d=>{n+=d.length;if(n>max){reject(Error('Photo too large (40 MB max)'));req.destroy()}else parts.push(d)});req.on('end',()=>resolve(Buffer.concat(parts)))});
let show=null,showAt=0;
const readShow=()=>{try{const m=fs.statSync(showFile).mtimeMs;if(m!==showAt){show=migrate(JSON.parse(fs.readFileSync(showFile,'utf8')));showAt=m}}catch(e){if(!show)console.error('Show not readable: '+e.message)}return show};
const cap=new Capture({dir:path.dirname(out),log:m=>console.log(m),show:readShow});cap.file=()=>out;cap.snaps=cap.load();

const send=(res,code,body,type='application/json')=>{res.writeHead(code,{'content-type':type,'cache-control':'no-store'});res.end(type==='application/json'?JSON.stringify(body):body)};
const body=req=>new Promise(r=>{let s='';req.on('data',d=>{s+=d;if(s.length>1e5)req.destroy()});req.on('end',()=>{try{r(JSON.parse(s||'{}'))}catch{r({})}})});
http.createServer(async(req,res)=>{
 try{
  if(req.method==='GET'&&req.url==='/')return send(res,200,PAGE,'text/html; charset=utf-8');
  // Photos of the Hog DMX output screen.
  if(req.method==='GET'&&req.url==='/api/photos')return send(res,200,{dir:photosDir,photos:readIndex()});
  if(req.method==='GET'&&req.url.startsWith('/photos/')){const f=path.basename(decodeURIComponent(req.url.slice(8)));const file=path.join(photosDir,f);if(!readIndex().some(x=>x.file===f)||!fs.existsSync(file))return send(res,404,{error:'Not found'});res.writeHead(200,{'content-type':Object.entries(EXT).find(([,e])=>f.endsWith('.'+e))?.[0]??'application/octet-stream'});return fs.createReadStream(file).pipe(res)}
  if(req.method==='POST'&&req.url.startsWith('/api/photo?')){const q=new URL(req.url,'http://x').searchParams,label=(q.get('label')??'').trim().slice(0,200),type=String(req.headers['content-type']??'').split(';')[0];
   if(!EXT[type])return send(res,400,{error:'Send a JPEG, PNG, HEIC or WebP photo'});const data=await raw(req);if(!data.length)return send(res,400,{error:'Empty photo'});
   const photos=readIndex(),n=(photos.at(-1)?.n??0)+1,file=`${String(n).padStart(3,'0')}-${slug(label)}.${EXT[type]}`;fs.writeFileSync(path.join(photosDir,file),data);photos.push({n,file,label,at:new Date().toISOString()});writeIndex(photos);console.log(`Photo ${n} · ${label||'(no label)'}`);return send(res,200,{n,file})}
  if(req.method==='POST'&&req.url==='/api/photo-label'){const b=await body(req),photos=readIndex(),x=photos.find(p=>p.file===b.file);if(!x)return send(res,404,{error:'Unknown photo'});x.label=String(b.label??'').trim().slice(0,200);writeIndex(photos);return send(res,200,{ok:true})}
  if(req.method==='POST'&&req.url==='/api/photo-delete'){const b=await body(req),photos=readIndex(),x=photos.find(p=>p.file===b.file);if(!x)return send(res,404,{error:'Unknown photo'});fs.rmSync(path.join(photosDir,x.file),{force:true});writeIndex(photos.filter(p=>p!==x));return send(res,200,{ok:true})}
  if(req.method==='GET'&&req.url.startsWith('/api/status'))return send(res,200,{...cap.status({snaps:50}),show:showFile});
  if(req.method==='POST'&&req.url==='/api/start')return send(res,200,await cap.start());
  if(req.method==='POST'&&req.url==='/api/stop')return send(res,200,cap.stop());
  if(req.method==='POST'&&req.url==='/api/snap'){const b=await body(req),ids=String(b.ids??'').split(/[\s,]+/).filter(Boolean);
   if(!String(b.label??'').trim())return send(res,400,{error:'Give the snapshot a label'});return send(res,200,cap.snap({label:String(b.label).trim().slice(0,200),ids:ids.length?ids:undefined}))}
  if(req.method==='POST'&&req.url==='/api/delete'){const b=await body(req);cap.remove(b.id);return send(res,200,{ok:true})}
  send(res,404,{error:'Not found'});
 }catch(e){send(res,400,{error:e.message})}
}).listen(port,lan?'0.0.0.0':'127.0.0.1',()=>{console.log(`Hog capture · http://127.0.0.1:${port} · photos in ${photosDir}`);if(lan)for(const a of Object.values(os.networkInterfaces()).flat())if(a?.family==='IPv4'&&!a.internal)console.log(`  on the network: http://${a.address}:${port}`)});
process.on('SIGINT',()=>{cap.stop();process.exit(0)});

const PAGE=`<!doctype html><meta charset="utf-8"><title>Hog capture</title><meta name="viewport" content="width=device-width">
<style>body{font:14px system-ui;background:#0f1720;color:#dfe7ef;margin:0;padding:18px;max-width:900px}h1{font-size:18px;margin:0 0 4px}
small,.muted{color:#8a9bb0}button{background:#223244;color:#e6eef6;border:1px solid #33475c;border-radius:8px;padding:7px 12px;font:inherit;cursor:pointer}
button.go{background:#2f7a55;border-color:#3c9a6b}input{background:#0b1218;color:#e6eef6;border:1px solid #33475c;border-radius:8px;padding:7px 10px;font:inherit}
.row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin:10px 0}.card{background:#16212c;border:1px solid #243444;border-radius:10px;padding:10px 12px;margin:8px 0}
code{font:12px ui-monospace,monospace;color:#bfe3c9}table{border-collapse:collapse;width:100%;margin-top:6px}td{padding:2px 8px 2px 0;vertical-align:top;font:12px ui-monospace,monospace}.err{color:#ff9b8a}</style>
<h1>Hog capture</h1><div class="muted">Photos of the Hog's DMX output screen, labelled, in order, for the agent to read.</div>
<div class="card"><div class="row"><input id="plabel" placeholder="Label for the next photo: what you did on the Hog (e.g. defaults, 2305 fog on)" style="flex:1;min-width:260px"><label class="go" style="background:#2f7a55;border:1px solid #3c9a6b;border-radius:8px;padding:7px 12px;cursor:pointer">Add photos<input id="pfile" type="file" accept="image/*" capture="environment" multiple hidden></label><button id="camOn">Use camera</button></div><div id="cam" hidden><video id="video" autoplay playsinline muted style="width:100%;max-height:60vh;border-radius:8px;background:#000"></video><div class="row"><select id="camList"></select><button id="shoot" class="go">Take photo</button><button id="camOff">Close camera</button></div></div><small>Start with the defaults, then one photo per action. You can also drop photos on this page. Saved in order to <code id="pdir"></code></small><div id="pmsg" class="err"></div></div>
<div id="photos"></div>
<details style="margin-top:18px"><summary class="muted">Art-Net capture (needs the Hog sending Art-Net to this Mac)</summary>
<div class="row"><button id="start" class="go">Start listening</button><button id="stop">Stop</button><span id="state" class="muted"></span></div>
<div id="unis" class="muted"></div>
<div class="card"><div class="row"><input id="label" placeholder="Label: what you set on the Hog / what you see (e.g. 2305 fog on)" style="flex:1;min-width:260px">
<input id="ids" placeholder="Fixtures (optional): 2301 2305" style="width:200px"><button id="snap" class="go">Snap</button></div>
<small>Snap the defaults first, then one snap per action: values that changed since the previous snap are highlighted. With no fixtures given, every patched fixture with any value above 0 is saved. Saved to <code id="file"></code></small><div id="msg" class="err"></div></div>
<div id="snaps"></div></details>
<script>
const $=s=>document.querySelector(s),api=(p,b)=>fetch('/api/'+p,b===undefined?{}:{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(b)}).then(r=>r.json());
const esc=s=>String(s).replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c]));
async function load(){const s=await api('status');$('#state').textContent=s.listening?'Listening on UDP 6454':'Not listening';if(s.error)$('#state').textContent+=' · '+s.error;
 $('#file').textContent=s.file;$('#unis').innerHTML=s.universes.length?s.universes.map(u=>'Art-Net '+u.artnet+(u.hog!=null?' (Hog '+u.hog+')':'')+' from '+esc(u.source)+' · '+u.packets+' packets · '+u.ageSeconds+' s ago').join('<br>'):(s.note?esc(s.note):'');
 const prev={};s.snaps.forEach((x,k)=>{x.before=k?s.snaps[k-1]:null});$('#snaps').innerHTML=s.snaps.slice().reverse().map(x=>'<div class="card"><div class="row" style="margin:0"><b>'+esc(x.label)+'</b><small>'+new Date(x.at).toLocaleTimeString()+'</small><span style="flex:1"></span><button data-del="'+x.id+'">Delete</button></div><table>'+Object.entries(x.fixtures).map(([id,f])=>'<tr><td>'+esc(id)+'</td><td>'+esc(f.patch)+'</td><td>'+f.dmx.map((v,i)=>{const b=x.before?.fixtures?.[id]?.dmx?.[i]??0,ch=(i+1)+':'+v;return v!==b?'<b style="color:#ffd27a">'+ch+'</b>':ch}).join(' ')+'</td></tr>').join('')+'</table></div>').join('');
 document.querySelectorAll('[data-del]').forEach(b=>b.onclick=async()=>{await api('delete',{id:b.dataset.del});load()})}
$('#start').onclick=async()=>{const r=await api('start',{});$('#msg').textContent=r.error??'';load()};$('#stop').onclick=async()=>{await api('stop',{});load()};
$('#snap').onclick=async()=>{const r=await api('snap',{label:$('#label').value,ids:$('#ids').value});$('#msg').textContent=r.error??'';if(!r.error)$('#label').value='';load()};
$('#label').onkeydown=e=>{if(e.key==='Enter')$('#snap').click()};load();setInterval(load,1000);
async function photos(){const r=await api('photos');$('#pdir').textContent=r.dir;$('#photos').innerHTML=r.photos.slice().reverse().map(p=>'<div class="card row" style="align-items:flex-start"><a href="/photos/'+encodeURIComponent(p.file)+'" target="_blank"><img src="/photos/'+encodeURIComponent(p.file)+'" style="width:180px;border-radius:6px"></a><div style="flex:1"><b>#'+p.n+'</b> <small>'+new Date(p.at).toLocaleTimeString()+'</small><div class="row"><input data-plabel="'+esc(p.file)+'" value="'+esc(p.label)+'" style="flex:1"><button data-pdel="'+esc(p.file)+'">Delete</button></div></div></div>').join('');
 document.querySelectorAll('[data-plabel]').forEach(i=>i.onchange=()=>api('photo-label',{file:i.dataset.plabel,label:i.value}));document.querySelectorAll('[data-pdel]').forEach(b=>b.onclick=async()=>{await api('photo-delete',{file:b.dataset.pdel});photos()})}
async function upload(files){$('#pmsg').textContent='';const label=$('#plabel').value.trim(),list=[...files].filter(f=>f.type.startsWith('image/'));
 for(const [k,f] of list.entries()){const r=await fetch('/api/photo?label='+encodeURIComponent(list.length>1&&label?label+' ('+(k+1)+')':label),{method:'POST',headers:{'content-type':f.type||'image/jpeg'},body:f}).then(r=>r.json());if(r.error){$('#pmsg').textContent=r.error;break}}$('#plabel').value='';$('#pfile').value='';photos()}
// Live camera (getUserMedia: works on localhost or HTTPS only; over plain http on a phone use Add photos, which opens its camera).
let stream=null;async function camera(deviceId){if(!navigator.mediaDevices?.getUserMedia){$('#pmsg').textContent='The live camera needs this page on localhost or HTTPS. Use Add photos instead.';return}
 stream?.getTracks().forEach(t=>t.stop());try{stream=await navigator.mediaDevices.getUserMedia({video:deviceId?{deviceId:{exact:deviceId}}:{facingMode:'environment',width:{ideal:1920},height:{ideal:1080}},audio:false})}catch(e){$('#pmsg').textContent='Camera not available: '+e.message;return}
 $('#video').srcObject=stream;$('#cam').hidden=false;const cams=(await navigator.mediaDevices.enumerateDevices()).filter(d=>d.kind==='videoinput'),cur=stream.getVideoTracks()[0]?.getSettings().deviceId;
 $('#camList').innerHTML=cams.map((d,i)=>'<option value="'+d.deviceId+'"'+(d.deviceId===cur?' selected':'')+'>'+esc(d.label||'Camera '+(i+1))+'</option>').join('');$('#camList').hidden=cams.length<2}
$('#camOn').onclick=()=>camera();$('#camList').onchange=e=>camera(e.target.value);$('#camOff').onclick=()=>{stream?.getTracks().forEach(t=>t.stop());stream=null;$('#cam').hidden=true};
$('#shoot').onclick=()=>{const v=$('#video');if(!v.videoWidth)return;const c=document.createElement('canvas');c.width=v.videoWidth;c.height=v.videoHeight;c.getContext('2d').drawImage(v,0,0);c.toBlob(b=>upload([new File([b],'camera.jpg',{type:'image/jpeg'})]),'image/jpeg',.92)};
$('#pfile').onchange=e=>upload(e.target.files);document.addEventListener('dragover',e=>e.preventDefault());document.addEventListener('drop',e=>{e.preventDefault();upload(e.dataTransfer.files)});photos();
</script>`;
