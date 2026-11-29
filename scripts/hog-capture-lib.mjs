// Hog capture dev tool (scripts/hog-capture.mjs, never shipped in the app; 2026-11-29): listen to the Art-Net DMX another console sends (the Hog), and take labelled
// snapshots of it ("3901 red", "fog on") per universe and per patched fixture, saved in <data>/hog-captures.json so an agent
// can read exactly which values make a fixture do what. Listens only while started. Sends nothing. Dependency-free.
import dgram from 'node:dgram';import path from 'node:path';import fs from 'node:fs';import {networkInterfaces} from 'node:os';
import {writeAtomic} from '../engine/safety.mjs';import {PROFILE_DEFS} from '../engine/model.mjs';

const HEADER=Buffer.from('Art-Net\0');
const MAX_SNAPS=300;
// ArtDMX: "Art-Net\0", opcode 0x5000 (little endian), protocol version, sequence, physical, universe (15-bit, little endian),
// length (big endian), then the channel data.
export function parseArtDmx(msg){
 if(msg.length<18||!msg.subarray(0,8).equals(HEADER)||msg.readUInt16LE(8)!==0x5000)return null;
 const universe=msg.readUInt16LE(14)&0x7fff,length=Math.min(512,msg.readUInt16BE(16));if(msg.length<18+length)return null;
 const data=Buffer.alloc(512);msg.copy(data,0,18,18+length);return {universe,data};
}

export class Capture{
 constructor({dir,log=()=>{},show=()=>null,socketFactory=()=>dgram.createSocket({type:'udp4',reuseAddr:true}),ownAddresses=localAddresses,now=()=>Date.now()}={}){
  this.dir=dir;this.log=log;this.show=show;this.socketFactory=socketFactory;this.ownAddresses=ownAddresses;this.now=now;
  this.socket=null;this.frames=new Map();this.snaps=this.load();this.error=null;this.startedAt=null;
 }
 file(){return this.dir&&path.join(this.dir,'hog-captures.json')}
 load(){try{return JSON.parse(fs.readFileSync(this.file(),'utf8')).snaps??[]}catch{return []}}
 save(){if(this.dir)writeAtomic(this.file(),JSON.stringify({about:'Hog capture snapshots: Art-Net DMX received from another console, labelled by the operator (docs/HOG-CAPTURE.md).',snaps:this.snaps},null,1))}
 async start(){
  if(this.socket)return this.status();this.frames.clear();this.error=null;const own=new Set(this.ownAddresses());
  const socket=this.socketFactory();
  await new Promise((resolve,reject)=>{socket.once('error',reject);socket.bind(6454,'0.0.0.0',()=>{socket.removeListener('error',reject);resolve()})}).catch(e=>{try{socket.close()}catch{}throw Error(`Cannot listen on Art-Net port 6454 (${e.code??e.message}). Another Art-Net program may hold it.`)});
  socket.on('error',e=>{this.error=e.message});
  socket.on('message',(msg,rinfo)=>{if(own.has(rinfo.address))return;const p=parseArtDmx(msg);if(!p)return;
   const f=this.frames.get(p.universe)??{packets:0};f.data=p.data;f.source=rinfo.address;f.at=this.now();f.packets++;this.frames.set(p.universe,f)});
  this.socket=socket;this.startedAt=this.now();this.log('Hog capture listening on Art-Net port 6454');return this.status();
 }
 stop(){if(!this.socket)return this.status();try{this.socket.close()}catch{}this.socket=null;this.log('Hog capture stopped');return this.status()}
 // Art-Net universe → the show's (Hog) universe, through settings.mappings.
 hogUniverse(show,artnet){for(const [hog,a] of Object.entries(show?.settings?.mappings??{}))if(a===artnet)return +hog;return null}
 universes(){const show=this.show(),now=this.now();return [...this.frames].sort((a,b)=>a[0]-b[0]).map(([u,f])=>({artnet:u,hog:this.hogUniverse(show,u),source:f.source,packets:f.packets,ageSeconds:+((now-f.at)/1000).toFixed(1)}))}
 status({snaps=10}={}){return {listening:!!this.socket,startedAt:this.startedAt?new Date(this.startedAt).toISOString():null,error:this.error,universes:this.universes(),file:this.file(),snapCount:this.snaps.length,snaps:snaps?this.snaps.slice(-snaps):[],
  note:this.socket&&!this.frames.size?'Nothing received yet. The Hog must send Art-Net to this Mac: broadcast, or unicast to this Mac\'s address.':undefined}}
 // A snapshot: per patched fixture (ids/group or every fixture on a received universe) its channel values, plus the
 // non-zero channels of each received universe.
 snap({label,ids}){
  if(!this.socket)throw Error('Start the capture first');if(!this.frames.size)throw Error('No Art-Net received yet: check the Hog is sending to this Mac');
  const show=this.show(),want=ids?new Set(ids):null,fixtures={};
  for(const f of show?.fixtures??[]){if(want&&!want.has(f.id))continue;const a=show.settings.mappings[f.universe],fr=a===undefined?null:this.frames.get(a),n=PROFILE_DEFS[f.profile]?.channels||0;
   if(!fr||!n||!f.address)continue;const values=[...fr.data.subarray(f.address-1,f.address-1+n)];if(!want&&values.every(v=>v===0))continue;fixtures[f.id]={patch:`${f.universe}:${f.address}`,profile:f.profile,dmx:values}}
  const universes={};for(const [u,fr] of this.frames){const set={};fr.data.forEach((v,i)=>{if(v)set[i+1]=v});universes[u]={hog:this.hogUniverse(show,u),source:fr.source,channels:set}}
  const snap={id:this.now().toString(36),at:new Date(this.now()).toISOString(),label,fixtures,universes};this.snaps.push(snap);if(this.snaps.length>MAX_SNAPS)this.snaps.splice(0,this.snaps.length-MAX_SNAPS);this.save();
  this.log(`Hog capture · “${label}” · ${Object.keys(fixtures).length} fixtures`);return snap;
 }
 remove(id){const n=this.snaps.length;this.snaps=id?this.snaps.filter(s=>s.id!==id):[];if(this.snaps.length===n&&id)throw Error('Unknown snapshot '+id);this.save()}
}
function localAddresses(){return Object.values(networkInterfaces()).flat().filter(Boolean).map(i=>i.address)}
