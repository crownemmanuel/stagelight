// StageNet (docs/STAGENET.md, 2026-12-07): how StageMics, LiveStage and StageLight find each other on the show network,
// so nobody has to type (and re-type after a DHCP change) another computer's IP. The protocol is shared/stagenet.ts,
// identical in all three repositories (do not edit it here alone). Node loads that .ts file directly (type stripping).
//
// Two UDP sockets: `listen` binds 0.0.0.0:1449 with reuseAddr so every app on this computer hears the broadcasts, and
// `ctl` (an ephemeral port, sent as `ctl` in `here`) sends everything and receives the answers (here to our who, pong).
// Every STAGENET_BEAT_MS: `here` to the broadcast address of every non-internal IPv4 card plus 255.255.255.255, a
// unicast `who` to each address the operator added by hand (another subnet), and expiry. Nothing per engine tick.
// Discovery is read-only: no message here changes the show, the desk or the rig, and nothing goes to Art-Net.
// Separate from engine/peers.mjs (UDP 1463), which stays the StageLight-to-StageLight clash check before arming.
import dgram from 'node:dgram';import crypto from 'node:crypto';import fs from 'node:fs';import path from 'node:path';
import {STAGENET_PORT,STAGENET_VERSION,STAGENET_BEAT_MS,STAGENET_STALE_MS,STAGENET_MAX_BYTES,STAGENET_APPS,encodeStageNet,decodeStageNet,stageNetBroadcast,stageNetRank,StageNetTable} from '../shared/stagenet.ts';
import {interfaces} from './output.mjs';
import {computerName} from './peers.mjs';
import {writeAtomic} from './safety.mjs';

export {STAGENET_PORT,STAGENET_APPS};
// Read-only network commands that touch neither the show nor the rig: server.mjs runs them outside the one-at-a-time
// command queue, so a link test waiting on a silent computer never holds up GO.
export const STAGENET_COMMANDS=new Set(['network.peers','network.test','network.add']);
export const IPV4=/^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const MAX_MANUAL=16;

export class StageNet{
 // state(): {armed, failing, target, artnetPort, show, oscPort, httpPort (only while Other computers is on), wallPort, targets}
 constructor({port=STAGENET_PORT,socketFactory=kind=>dgram.createSocket({type:'udp4',reuseAddr:kind==='listen'}),listInterfaces=interfaces,dataDir=null,name=computerName(),version='0.0.0',
  now=()=>Date.now(),log=()=>{},state=()=>({}),beatMs=STAGENET_BEAT_MS,staleMs=STAGENET_STALE_MS,limitedBroadcast=true,fetch:fetchFn=globalThis.fetch}={}){
  Object.assign(this,{port,socketFactory,listInterfaces,dataDir,name,version,now,log,state,beatMs,staleMs,limitedBroadcast,fetchFn});
  this.file=dataDir?path.join(dataDir,'stagenet.json'):null;const saved=this.load();
  this.id=saved.id??crypto.randomUUID();this.manual=saved.manual??[];if(this.file&&!saved.id)this.save();
  this.table=new StageNetTable(this.id);this.listen=null;this.ctl=null;this.listening=false;this.error=null;this.beat=null;this.pings=new Map();this.seq=0;this.waiters=new Set();this.lastKey=null;
 }
 // The install id and manual addresses live on this computer (<data>/stagenet.json), never in the show.
 load(){if(!this.file)return {};try{const j=JSON.parse(fs.readFileSync(this.file,'utf8'));return {id:typeof j.id==='string'&&/^[\w-]{8,64}$/.test(j.id)?j.id:null,manual:Array.isArray(j.manual)?j.manual.filter(a=>IPV4.test(a)).slice(0,MAX_MANUAL):[]}}catch{return {}}}
 save(){if(!this.file)return;try{fs.mkdirSync(this.dataDir,{recursive:true});writeAtomic(this.file,JSON.stringify({version:1,id:this.id,manual:this.manual},null,1))}catch(e){this.log('StageNet: '+e.message)}}
 async open(kind,port){const s=this.socketFactory(kind);
  await new Promise((resolve,reject)=>{s.once('error',reject);s.bind(port,()=>{s.removeListener('error',reject);resolve()})}).catch(e=>{try{s.close()}catch{}throw e});
  try{s.setBroadcast?.(true)}catch{}s.on('error',e=>{this.error=e.message});s.on('message',(m,r)=>this.handle(m,r));return s}
 async start(){if(this.listen||this.ctl)return this;
  try{this.ctl=await this.open('ctl',0)}catch(e){this.error=`StageNet could not open a UDP socket (${e.code??e.message}): other apps cannot be found from here.`;this.log(this.error);return this}
  try{this.listen=await this.open('listen',this.port);this.listening=true;this.error=null}
  catch(e){this.error=`UDP ${this.port} could not be opened (${e.code??e.message}): this Mac still announces itself and can ask addresses, but does not hear other apps' broadcasts.`;this.log(this.error)}
  this.broadcast({t:'who',id:this.id,app:'stagelight'});this.askManual();this.announce();
  this.beat=setInterval(()=>this.tick(),this.beatMs);this.beat.unref?.();return this}
 tick(){this.table.expire(this.now(),this.staleMs);this.announce();this.askManual()}
 ctlPort(){try{return this.ctl?.address?.().port??0}catch{return 0}}
 // This computer's IPv4 addresses, show network first.
 addrs(){return this.listInterfaces().filter(i=>!i.internal&&IPV4.test(i.address)).sort((a,b)=>stageNetRank(a.address)-stageNetRank(b.address)).map(i=>i.address)}
 here(){const s=this.state()??{},armed=!!s.armed,target=s.target||null;
  const ports={...(s.httpPort?{http:s.httpPort}:{}),...(s.oscPort?{osc:s.oscPort}:{}),...(s.wallPort?{wall:s.wallPort}:{})};
  // Art-Net has no acknowledgment: the link is only known to be bad (packets not getting out), never known good.
  const links=[...(target?[{to:'artnet',target:`${target}:${s.artnetPort??6454}`,ok:armed&&s.failing?false:null}]:[]),
   ...(s.targets??[]).filter(t=>t.enabled!==false).slice(0,8).map(t=>({to:/livestage/i.test(t.name)?'livestage':/stagemics/i.test(t.name)?'stagemics':String(t.id).slice(0,24),target:(t.kind==='osc'?`${t.host}:${t.port}`:String(t.url??'').replace(/^https?:\/\//,'').split('/')[0]).slice(0,64),ok:null}))];
  const m={t:'here',id:this.id,app:'stagelight',name:this.name,version:this.version,host:computerName(),addrs:this.addrs().slice(0,8),ctl:this.ctlPort(),ports,protocols:{stagenet:STAGENET_VERSION,look:1,api:1},
   show:s.show??null,showMachine:armed,...(s.takeover?{takeover:true}:{}),busy:armed?'Output armed':null,status:(s.takeover?'MANUAL TAKEOVER · ':'')+(armed?`Output armed · ${target??'no console'}${s.failing?' · not getting out':''}`:'Not armed'),links};
  while(m.links.length&&Buffer.byteLength(encodeStageNet(m))>STAGENET_MAX_BYTES)m.links.pop();return m}
 send(m,host,port){if(!this.ctl||!host||!port)return false;try{this.ctl.send(Buffer.from(encodeStageNet(m)),port,host,()=>{});return true}catch(e){this.error=e.message;return false}}
 targets(){const out=new Set(this.listInterfaces().filter(i=>!i.internal).map(i=>stageNetBroadcast(i.address,i.netmask)).filter(Boolean));if(this.limitedBroadcast)out.add('255.255.255.255');return [...out]}
 broadcast(m){for(const b of this.targets())this.send(m,b,this.port)}
 announce(){const h=this.here();this.lastKey=key(h);this.broadcast(h)}
 askManual(){for(const a of this.manual)this.send({t:'who',id:this.id,app:'stagelight'},a,this.port)}
 // After every engine command: announce at once when something others show changed (armed, show, ports), not only on the beat.
 sync(){if(!this.ctl)return;const h=this.here();if(key(h)!==this.lastKey){this.lastKey=key(h);this.broadcast(h)}}
 handle(buf,rinfo){if(!Buffer.isBuffer(buf)||buf.length>STAGENET_MAX_BYTES*4)return;const m=decodeStageNet(buf.toString('utf8'));if(!m||m.id===this.id)return;
  const ip=rinfo.address;
  if(m.t==='who')this.send(this.here(),ip,rinfo.port);
  else if(m.t==='ping')this.send({t:'pong',id:this.id,n:m.n,app:'stagelight',version:this.version},ip,rinfo.port);
  else if(m.t==='pong'){const w=this.pings.get(m.n);if(w){this.pings.delete(m.n);w(m)}}
  // outline? is LiveStage's to answer, outline is for apps that asked: StageLight asks for neither.
  if(m.t==='here'||m.t==='bye'||m.t==='pong'||m.t==='who'||m.t==='ping'){this.table.heard(m,ip,this.now(),m.t==='here'&&this.manual.includes(ip));if(m.t==='here')for(const w of this.waiters)w()}}
 wait(ok,ms){return new Promise(resolve=>{let t;const done=()=>{if(!ok())return;clearTimeout(t);this.waiters.delete(done);resolve(true)};t=setTimeout(()=>{this.waiters.delete(done);resolve(false)},ms);t.unref?.();this.waiters.add(done);done()})}
 list(){this.table.expire(this.now(),this.staleMs);const t=this.now();return this.table.list().map(p=>({...p,label:STAGENET_APPS[p.app],ageMs:Math.max(0,t-p.seen),online:t-p.seen<=this.beatMs*1.75,seen:new Date(p.seen).toISOString()}))}
 find(peer){return this.table.peers.get(peer)??this.table.list().find(p=>p.ip===peer||p.addrs.includes(peer))??null}
 status(){return {listening:this.listening,port:this.port,ctl:this.ctlPort(),error:this.error,id:this.id,manual:[...this.manual],self:this.ctl?this.here():null,peers:this.list()}}
 // Ask an address by hand (an app on another subnet, or before its first broadcast is heard). Kept until removed.
 async add(address,{remove=false,waitMs=800}={}){if(!IPV4.test(address))throw Error(`${address} is not an IPv4 address, like 192.168.1.20`);
  if(remove){this.manual=this.manual.filter(a=>a!==address);this.save();for(const p of this.table.peers.values())if(p.ip===address)delete p.manual;return {removed:address,manual:[...this.manual]}}
  if(!this.manual.includes(address)){if(this.manual.length>=MAX_MANUAL)throw Error(`At most ${MAX_MANUAL} addresses: remove one first`);this.manual.push(address);this.save()}
  if(!this.ctl)return {added:address,asked:false,found:[],manual:[...this.manual],note:'StageNet is not running in this engine, so the address was saved but not asked.'};
  this.send({t:'who',id:this.id,app:'stagelight'},address,this.port);const seen=()=>this.table.list().some(p=>p.ip===address);await this.wait(seen,waitMs);
  const found=this.list().filter(p=>p.ip===address);
  return {added:address,asked:true,found,manual:[...this.manual],note:found.length?`Found ${found.map(p=>`${p.label} on ${p.name}`).join(', ')}.`:`No answer from ${address} yet: it is asked again every ${this.beatMs/1000} s. An app answers only while it runs; another computer's firewall must let UDP ${this.port} in.`}}
 // StageNet ping to the app's ctl port: round trip in ms, or null after timeoutMs.
 ping(ip,port,timeoutMs=1500){if(!this.ctl)return Promise.resolve(null);const n=++this.seq,t0=performance.now();
  return new Promise(resolve=>{const t=setTimeout(()=>{this.pings.delete(n);resolve(null)},timeoutMs);t.unref?.();this.pings.set(n,m=>{clearTimeout(t);resolve({ms:Math.round((performance.now()-t0)*10)/10,app:m.app,version:m.version})});
   if(!this.send({t:'ping',id:this.id,n},ip,port)){clearTimeout(t);this.pings.delete(n);resolve(null)}})}
 // Test the link to a peer (id or ip): StageNet ping, plus for StageMics a read-only GET /api/ping on its HTTP port.
 async test(peer,{timeoutMs=1500,httpTimeoutMs=2000}={}){
  const p=this.find(peer);if(!p&&!IPV4.test(peer))throw Error(`No app ${peer} on the show network: give an id from network.peers or an IPv4 address`);
  const ip=p?.ip??peer,port=p?.ctl||this.port,steps=[];
  const pong=await this.ping(ip,port,timeoutMs);
  steps.push({id:'stagenet',ok:!!pong,ms:pong?.ms??null,label:pong?`StageNet answered from ${ip}:${port} in ${pong.ms} ms`:`No StageNet answer from ${ip}:${port} within ${timeoutMs} ms`+(p?'':' (asked on the shared port: an app on that computer must be running)')});
  const app=p?.app??pong?.app??null;
  if(app==='stagemics'&&p?.ports?.http){const url=`http://${ip}:${p.ports.http}/api/ping`,t0=performance.now();
   try{const r=await this.fetchFn(url,{method:'GET',signal:AbortSignal.timeout(httpTimeoutMs)});const ms=Math.round((performance.now()-t0)*10)/10;let body=null;try{body=await r.json()}catch{}
    steps.push({id:'http',ok:r.ok,ms,status:r.status,label:r.ok?`StageMics HTTP answered ${url} in ${ms} ms`:`StageMics HTTP ${url} answered ${r.status}`,...(body&&typeof body==='object'?{reply:body}:{})})}
   catch(e){steps.push({id:'http',ok:false,ms:null,label:`StageMics HTTP ${url} did not answer within ${httpTimeoutMs/1000} s (${e.name==='TimeoutError'?'timeout':e.cause?.code??e.message})`})}}
  return {ok:steps.every(s=>s.ok),peer:p?{id:p.id,app:p.app,name:p.name,ip,version:p.version}:{ip,app},steps,at:new Date().toISOString(),note:'Read-only: a StageNet ping and, for StageMics, GET /api/ping. Nothing was changed on either computer.'}}
 close(){clearInterval(this.beat);this.beat=null;
  if(this.ctl)this.broadcast({t:'bye',id:this.id});const socks=[this.listen,this.ctl];this.listen=this.ctl=null;this.listening=false;
  setTimeout(()=>{for(const s of socks)try{s?.close()}catch{}},50).unref?.()}
}
const key=h=>JSON.stringify([h.showMachine,h.takeover,h.show,h.status,h.ports,h.links,h.addrs]);
