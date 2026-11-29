// Other StageLights on the lighting network (docs/SHOW-SAFETY.md, "Two StageLights on one console", 2026-11-29).
// Two armed copies sending the same Art-Net universes to the same console make every fixture flip between both looks,
// and Art-Net itself gives neither of them a way to notice. So each StageLight announces itself on its own UDP port
// (1463, LIGHTS_PEER_PORT, `off` disables), apart from Art-Net so the console and nodes never see it:
//  · here  {id,name,armed,target,universes}: broadcast every second while armed, once when output stops, and as the answer to who
//  · who   {id}: sent before arming; every StageLight answers with here
//  · yield {id,to,name}: Take over; the StageLight whose id is `to` stops sending (no blackout) and answers here (armed:false)
// Nothing runs per tick, and nothing is sent while disarmed except answers. Old builds do not answer, and any other
// Art-Net software is invisible to this: it only finds StageLights.
import dgram from 'node:dgram';import os from 'node:os';import crypto from 'node:crypto';
import {interfaces,pickSource} from './output.mjs';

export const PEER_PORT=1463;
const MAGIC='StageLight-peer/1\n';
export const encodePeer=m=>Buffer.from(MAGIC+JSON.stringify(m));
export function decodePeer(b){if(!Buffer.isBuffer(b)||b.length>4096)return null;const s=b.toString('utf8');if(!s.startsWith(MAGIC))return null;
 try{const m=JSON.parse(s.slice(MAGIC.length));return m&&typeof m==='object'&&typeof m.id==='string'&&['here','who','yield'].includes(m.type)?m:null}catch{return null}}
const n=s=>s.split('.').reduce((a,x)=>a*256+Number(x),0),ip=v=>[v>>>24,(v>>>16)&255,(v>>>8)&255,v&255].join('.');
export const broadcastFor=(address,netmask)=>ip(((n(address)&n(netmask))|(~n(netmask)>>>0))>>>0);
export const computerName=()=>os.hostname().replace(/\.local$/i,'')||'this Mac';
const ints=v=>Array.isArray(v)?[...new Set(v.filter(Number.isInteger))].sort((a,b)=>a-b).slice(0,64):[];
const clean=(v,max=80)=>typeof v==='string'?v.slice(0,max):'';
// Another StageLight clashes with this one when it is armed and sends any of the same Art-Net universes to the same console.
export const clashes=(mine,list)=>list.filter(p=>p.armed&&p.target===mine.target&&p.universes.some(u=>mine.universes.includes(u))).map(p=>({...p,shared:p.universes.filter(u=>mine.universes.includes(u))}));

export class Peers{
 // state(): {armed,target,source,adapter,universes} of this engine. onYield({name,ip}): stop sending, called for a Take over.
 constructor({port=PEER_PORT,socketFactory=()=>dgram.createSocket({type:'udp4',reuseAddr:true}),listInterfaces=interfaces,name=computerName(),id=crypto.randomUUID(),now=()=>Date.now(),log=()=>{},state=()=>({armed:false,universes:[]}),onYield=null,staleMs=4000,beatMs=1000,discoverMs=400,takeOverMs=1500}={}){
  Object.assign(this,{port,socketFactory,listInterfaces,name,id,now,log,state,onYield,staleMs,beatMs,discoverMs,takeOverMs});this.socket=null;this.listening=false;this.error=null;this.seen=new Map();this.waiters=new Set();this.beat=null;this.wasArmed=false;
 }
 async start(){if(this.socket)return this;const s=this.socketFactory();
  try{await new Promise((resolve,reject)=>{s.once('error',reject);s.bind(this.port,()=>{s.removeListener('error',reject);resolve()})});
   try{s.setBroadcast?.(true)}catch{}s.on('error',e=>{this.error=e.message});s.on('message',(m,r)=>this.handle(m,r));this.socket=s;this.listening=true;this.error=null}
  catch(e){try{s.close()}catch{}this.error=`UDP ${this.port} could not be opened (${e.code??e.message}): this Mac cannot see other StageLights or warn about them.`;this.log(this.error)}
  return this}
 here(){const s=this.state();return {type:'here',id:this.id,name:this.name,armed:!!s.armed,target:s.target??null,universes:ints(s.universes)}}
 send(msg,host,port=this.port){if(!this.socket)return;try{this.socket.send(encodePeer(msg),port,host,()=>{})}catch(e){this.error=e.message}}
 // The broadcast address of the card that sends (or would send) Art-Net: the lighting network, never every card.
 broadcast(msg){const s=this.state(),list=this.listInterfaces(),card=s.target?pickSource({source:s.source,target:s.target,adapter:s.adapter},list):null;if(card)this.send(msg,broadcastFor(card.address,card.netmask))}
 handle(buf,rinfo){const m=decodePeer(buf);if(!m||m.id===this.id)return;
  if(m.type==='here'){this.seen.set(m.id,{id:m.id,name:clean(m.name)||rinfo.address,ip:rinfo.address,armed:!!m.armed,target:clean(m.target,15)||null,universes:ints(m.universes),at:this.now()});for(const w of this.waiters)w()}
  else if(m.type==='who')this.send(this.here(),rinfo.address,rinfo.port);
  else if(m.type==='yield'&&m.to===this.id){const by={name:clean(m.name)||rinfo.address,ip:rinfo.address};
   Promise.resolve(this.state().armed?this.onYield?.(by):null).catch(e=>this.log('Take over: '+e.message)).finally(()=>{this.sync();this.send(this.here(),rinfo.address,rinfo.port)})}}
 // Called after every command: start or stop the once-a-second announcement when output is armed or stops.
 sync(){const armed=!!this.state().armed;if(armed===this.wasArmed)return;this.wasArmed=armed;clearInterval(this.beat);this.beat=null;
  if(armed){this.beat=setInterval(()=>this.broadcast(this.here()),this.beatMs);this.beat.unref?.()}this.broadcast(this.here())}
 list(){const t=this.now();for(const [k,p] of this.seen)if(t-p.at>this.staleMs)this.seen.delete(k);return [...this.seen.values()]}
 clashes(mine=this.state()){return clashes({target:mine.target,universes:ints(mine.universes)},this.list())}
 wait(ok,ms){return new Promise(resolve=>{const done=()=>{if(!ok())return;clearTimeout(t);this.waiters.delete(done);resolve(true)},t=setTimeout(()=>{this.waiters.delete(done);resolve(false)},ms);this.waiters.add(done);done()})}
 // Before arming: ask who is out there, then give them a moment to answer.
 async discover(ms=this.discoverMs){if(!this.listening)return [];this.broadcast({type:'who',id:this.id});await new Promise(r=>setTimeout(r,ms));return this.list()}
 // Take over: ask each clashing StageLight to stop, and wait for each to say it has.
 async takeOver(list,ms=this.takeOverMs){for(const p of list)this.send({type:'yield',id:this.id,to:p.id,name:this.name},p.ip);
  const off=()=>list.every(p=>this.seen.get(p.id)?.armed===false);await this.wait(off,ms);
  return {stopped:list.filter(p=>this.seen.get(p.id)?.armed===false),still:list.filter(p=>this.seen.get(p.id)?.armed!==false)}}
 status(){return {listening:this.listening,port:this.port,error:this.error,name:this.name,peers:this.list().map(({at,...p})=>({...p,seen:new Date(at).toISOString()}))}}
 close(){clearInterval(this.beat);this.beat=null;if(this.wasArmed){this.wasArmed=false;this.broadcast({...this.here(),armed:false})}const s=this.socket;this.socket=null;this.listening=false;if(s)setTimeout(()=>{try{s.close()}catch{}},50).unref?.()}
}
