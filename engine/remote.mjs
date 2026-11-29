// Other computers (docs/REMOTE-ACCESS.md): one switch that lets computers on this Mac's local network reach StageLight —
// LiveStage and other apps over OSC (port 1461), the wall video link (1455) and agents/apps over HTTP (1462) — with an
// optional numeric code. Off by default. No allowlist and no key to copy: once it is on, a computer on the same network
// only needs this Mac's IP (and the code, when one is set).
// - "Same network" = a private address (10/8, 172.16/12, 192.168/16, 169.254/16, 100.64/10 for Tailscale, loopback) or an
//   address on one of this Mac's own subnets. Anything else is refused, so nothing from the internet gets in.
// - The code (4–12 digits, optional) is sent as Authorization: Bearer <code> (or x-stagelight-code) over HTTP, as a string
//   argument of /stagelight/ping over OSC, or as ?code= on the wall video URL. A right code lets that computer's address in
//   until the code changes, the switch goes off or the engine restarts. Five wrong codes in a minute lock the address out
//   for 60 s.
// - Remote callers can never do what only a person at the desk may (REMOTE_REFUSED), and HTTP live commands are refused
//   while output is armed unless the operator allows it (allowLive). OSC keeps its own limits (it can never arm output).
// The desk's own server stays on 127.0.0.1 and its session token is never handed to another computer.
// Settings live in <data>/remote-access.json (owner-only, per computer, never in the show, versions or exports).
// No TLS: use a trusted show network, or a VPN (Tailscale) from anywhere else.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {COMMANDS} from './spec.mjs';
import {HUMAN_ONLY} from './assistant.mjs';
import {writeAtomic} from './safety.mjs';
export const DEFAULT_PORT=1462,CONNECTED_MS=30000,CODE_PATTERN=/^\d{4,12}$/;
// What a person at the show computer must do themselves. The assistant's HUMAN_ONLY set (arming output, resume, import,
// open, restore, performance lock, output and network set-up…) plus this set-up and the assistant's API key.
// schema (read-only) and agent.hello (the MCP heartbeat) stay open: a remote MCP client needs them.
export const REMOTE_REFUSED=new Set([...[...HUMAN_ONLY].filter(k=>!['schema','agent.hello'].includes(k)),'remote.configure','assistant.configure']);
export function remoteRefusal(name,{armed=false,allowLive=false}={}){
 if(REMOTE_REFUSED.has(name))return `Refused: ${name} can only be done at the show computer, never from another computer.`;
 if(COMMANDS[name]?.live&&armed&&!allowLive)return `Refused: physical output is armed and the operator has not let other computers change the live rig. Build and preview instead (lights_preview_cue is visualizer only), or ask the operator to tick "Let other computers run the live rig" in Settings → Other computers. (OSC triggers such as /stagelight/go are not affected.)`;
 return null;
}
export const normIP=a=>String(a??'').replace(/^::ffff:/i,'');
const v4=s=>{const m=/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);if(!m)return null;const p=m.slice(1).map(Number);if(p.some(x=>x>255))return null;return ((p[0]<<24)>>>0)+(p[1]<<16)+(p[2]<<8)+p[3]};
const PRIVATE=[['10.0.0.0',8],['172.16.0.0',12],['192.168.0.0',16],['169.254.0.0',16],['100.64.0.0',10],['127.0.0.0',8]].map(([ip,n])=>({base:v4(ip),mask:(0xffffffff<<(32-n))>>>0}));
const inNet=(a,base,mask)=>((a&mask)>>>0)===((base&mask)>>>0);
// A private address, or one on a subnet of this Mac (a venue network with public addresses still counts).
export function localAddress(ip,interfaces=[]){
 const s=normIP(ip);if(s==='::1')return true;const a=v4(s);if(a===null)return false;
 if(PRIVATE.some(p=>inNet(a,p.base,p.mask)))return true;
 return interfaces.some(i=>{const b=v4(i.address),m=v4(i.netmask??'');return b!==null&&m!==null&&m!==0&&inNet(a,b,m)});
}
const bearer=h=>{const m=/^Bearer\s+(\S+)$/i.exec(String(h??''));return m?m[1]:null};
const localIPv4=()=>Object.entries(os.networkInterfaces()).flatMap(([name,list])=>(list??[]).filter(i=>i.family==='IPv4'||i.family===4).map(i=>({name,address:i.address,netmask:i.netmask,internal:i.internal})));
const sameCode=(a,b)=>{const x=crypto.createHash('sha256').update(String(a)).digest(),y=crypto.createHash('sha256').update(String(b)).digest();return crypto.timingSafeEqual(x,y)};
export class RemoteAccess{
 // route(req,res,ctx) answers an admitted HTTP request (server.mjs): ctx = {ip}. portOverride (LIGHTS_REMOTE_PORT) wins over
 // the saved port. ports() gives the OSC and wall video ports for status. onChange(enabled) runs when the switch flips
 // (server.mjs re-binds the OSC listener). legacyLan: the show's old OSC "Show network" setting, carried over once.
 // trustLoopback: false only in tests, to check the code from 127.0.0.1.
 constructor({dataDir=null,portOverride=null,log=()=>{},route=null,now=()=>Date.now(),interfaces=localIPv4,ports=()=>({}),onChange=()=>{},legacyLan=false,trustLoopback=true}={}){
  Object.assign(this,{log,route,now,interfaces,ports,onChange,trustLoopback});this.portOverride=portOverride;
  this.file=dataDir?path.join(dataDir,'remote-access.json'):null;
  this.config={version:2,enabled:false,port:DEFAULT_PORT,code:null,allowLive:false};
  let migrate=legacyLan,oldFormat=false;
  try{if(this.file&&fs.existsSync(this.file)){const c=JSON.parse(fs.readFileSync(this.file,'utf8'));
   for(const k of ['enabled','port','allowLive'])if(c[k]!==undefined)this.config[k]=c[k];
   if(typeof c.code==='string'&&CODE_PATTERN.test(c.code))this.config.code=c.code;
   // Before 2026-11-29 the file held an allowlist and a key hash. Neither is used any more; on is kept as on.
   oldFormat=c.version!==2;if(!oldFormat||c.enabled)migrate=false}}
  catch{this.config.enabled=false;this.log('Settings for other computers could not be read: other computers stay off until it is turned on again.')}
  if(migrate){this.config.enabled=true;this.log('Other computers: on, carried over from the show network setting of the OSC listener')}
  if(migrate||oldFormat)try{this.save()}catch{}
  this.server=null;this.listening=false;this.error=null;this.retry=null;this.clients=new Map();this.failures=new Map();this.admitted=new Map();this.lastAccess=null;this.noted=new Map();
  this.counts={commands:0,refused:0,wrongCode:0,blocked:0};
 }
 get port(){return this.portOverride??this.config.port}
 get enabled(){return !!this.config.enabled}
 // Owner-only: it holds the code.
 save(){if(!this.file)return;writeAtomic(this.file,JSON.stringify(this.config,null,1));try{fs.chmodSync(this.file,0o600)}catch{}}
 local(ip){return localAddress(ip,this.interfaces())}
 // showCode: false for a caller on another computer (it knows the code already, or there is none).
 status({showCode=true}={}){
  // The show network first; VPN (Tailscale 100.64/10) and self-assigned (169.254) addresses last.
  const rank=a=>/^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(a)?1:a.startsWith('169.254.')?2:0;
  const now=this.now(),p=this.ports()??{},addresses=this.interfaces().filter(i=>!i.internal).sort((a,b)=>rank(a.address)-rank(b.address)).map(i=>({name:i.name,address:i.address,
   osc:p.osc?`${i.address}:${p.osc}`:null,http:`http://${i.address}:${this.port}`,wall:p.wall?`ws://${i.address}:${p.wall}/wall/in`:null}));
  const clients=[...this.clients.values()].sort((a,b)=>b.lastSeen-a.lastSeen).map(c=>({ip:c.ip,client:c.client??null,via:[...c.via],connected:now-c.lastSeen<CONNECTED_MS,firstSeen:new Date(c.firstSeen).toISOString(),lastSeen:new Date(c.lastSeen).toISOString(),commands:c.commands,refused:c.refused,lastCommand:c.lastCommand??null}));
  const c=this.config,first=addresses[0]?.address??'<this Mac\'s IP>';
  return {enabled:c.enabled,listening:this.listening,error:this.error,port:this.port,...(this.portOverride?{portFromEnv:true}:{}),oscPort:p.osc??null,wallPort:p.wall??null,addresses,
   hasCode:!!c.code,...(showCode?{code:c.code}:{}),allowLive:!!c.allowLive,clients,connected:clients.filter(x=>x.connected).length,lastAccess:this.lastAccess,counts:{...this.counts},
   note:c.enabled?`Other computers on this network can connect to ${first}${c.code?' with the code':''}: LiveStage → Settings → StageLight host ${first} port ${p.osc??1461}${c.code?' and the code':''}; agents: mcp/server.mjs with LIGHTS_URL=http://${first}:${this.port}${c.code?' and LIGHTS_CODE=<code>':''}. No encryption: use the show network or a VPN.`:'Other computers are off: only this Mac can reach StageLight. Turn it on in Settings → Other computers.'};
 }
 // Changes from remote.configure. code: 4–12 digits, or "" / null for none.
 async configure(args,{locked=false}={}){
  const c=this.config,next={...c};
  const opening=args.enabled===true||args.code!==undefined||args.port!==undefined||args.allowLive===true;
  if(locked&&opening)throw Error('The performance lock is on: unlock it to change who can connect. Turning other computers off always works.');
  if(args.code!==undefined){const s=args.code===null?'':String(args.code).trim();if(s&&!CODE_PATTERN.test(s))throw Error('The code is 4 to 12 digits, like 345677 (or empty for no code)');next.code=s||null}
  if(args.port!==undefined)next.port=args.port;
  if(args.allowLive!==undefined)next.allowLive=args.allowLive;
  if(args.enabled!==undefined)next.enabled=args.enabled;
  const flipped=!!next.enabled!==!!c.enabled,recoded=next.code!==c.code;
  Object.assign(c,next);
  if(recoded||!c.enabled){this.admitted.clear();this.failures.clear()}
  this.save();await this.apply();if(flipped)try{this.onChange(c.enabled)}catch{}
  const parts=[args.enabled!==undefined&&(c.enabled?'on':'off'),recoded&&(c.code?'code set':'no code'),args.port!==undefined&&`port ${c.port}`,args.allowLive!==undefined&&`live rig ${c.allowLive?'allowed':'not allowed'}`].filter(Boolean);
  this.log('Other computers · '+(parts.join(' · ')||'unchanged'));
  return {};
 }
 // Starts or stops the HTTP listener to match the switch. A failed listen (port taken) is reported in status and tried
 // again every 10 s while it is on; it never stops the engine.
 async apply(){
  clearTimeout(this.retry);this.retry=null;const want=this.config.enabled?`0.0.0.0:${this.port}`:null;
  if(this.server&&this.serverAt===want&&(this.listening||this.starting))return;
  await this.stop();if(!want)return;
  const server=http.createServer((req,res)=>this.request(req,res).catch(e=>{try{if(!res.headersSent)send(res,500,{error:e.message});else res.destroy()}catch{}}));
  server.on('clientError',(e,socket)=>{try{socket.destroy()}catch{}});server.requestTimeout=60000;server.headersTimeout=15000;
  this.server=server;this.serverAt=want;this.starting=true;
  await new Promise(resolve=>{server.once('error',e=>{this.starting=false;this.listening=false;this.error=e.message;if(this.server===server)this.server=null;this.log(`Other computers: cannot listen on port ${this.port}: ${e.message} (trying again every 10 s)`);this.retry=setTimeout(()=>this.apply().catch(()=>{}),10000);this.retry.unref?.();resolve()});
   server.listen(this.port,'0.0.0.0',()=>{this.starting=false;this.listening=true;this.error=null;this.log(`Other computers: listening on port ${this.port}`);resolve()})});
 }
 async stop(){const s=this.server;this.server=null;this.serverAt=null;this.listening=false;this.starting=false;if(s){s.closeAllConnections?.();await new Promise(r=>s.close(()=>r()))}}
 async close(){clearTimeout(this.retry);this.retry=null;await this.stop()}
 // One audit line per kind of refusal per address per minute, so a scanner cannot flood the audit log.
 note(key,message){const now=this.now(),last=this.noted.get(key);if(last&&now-last<60000)return;if(this.noted.size>500)this.noted.clear();this.noted.set(key,now);this.log(message)}
 client(ip){let c=this.clients.get(ip);if(!c){if(this.clients.size>200)this.clients.delete(this.clients.keys().next().value);c={ip,via:new Set(),firstSeen:this.now(),lastSeen:this.now(),commands:0,refused:0};this.clients.set(ip,c)}return c}
 seen(ip,via){const c=this.client(normIP(ip));c.lastSeen=this.now();if(via)c.via.add(via);return c}
 // Called for every admitted command from another computer (HTTP after the engine's policy check, OSC once routed).
 record(ip,command,{ok=true,client,via='http'}={}){const c=this.seen(ip,via);if(client)c.client=client;if(command!=='agent.hello'){c.lastCommand=command;c.commands++;this.counts.commands++;this.lastAccess={ip:c.ip,at:new Date(this.now()).toISOString(),command,via}}if(!ok){c.refused++;this.counts.refused++}}
 lockedOut(ip){const f=this.failures.get(ip);return !!f&&f.until>this.now()}
 failed(ip){const now=this.now(),f=this.failures.get(ip)??{n:0,since:now,until:0};this.counts.wrongCode++;if(now-f.since>60000){f.n=0;f.since=now}f.n++;if(f.n>=5){f.until=now+60000;f.n=0;f.since=now;this.log(`Other computers · ${ip} sent 5 wrong codes in a minute: refused for 60 s`)}if(this.failures.size>500)this.failures.clear();this.failures.set(ip,f)}
 // Is this address let in? null = yes; otherwise {status, code, error}. code: the code it sent, if any (a right one lets the
 // address in from now on). Loopback is always this Mac and never needs the code.
 admit(ip,code=null){
  ip=normIP(ip);if(this.trustLoopback&&(ip==='127.0.0.1'||ip==='::1'))return null;
  if(!this.config.enabled){this.counts.blocked++;return {status:503,code:'off',error:'Other computers are off on the show computer: turn it on there in Settings → Other computers.'}}
  if(!this.local(ip)){this.counts.blocked++;this.note('ip:'+ip,`Other computers · refused ${ip}: not on this Mac's local network`);return {status:403,code:'not-local',error:`${ip} is not on the show computer's local network. Connect from the same network, or over a VPN such as Tailscale.`}}
  if(!this.config.code||this.admitted.has(ip))return null;
  if(this.lockedOut(ip))return {status:429,code:'locked-out',error:'Too many wrong codes from this computer: wait a minute and check the code'};
  if(code!==null&&code!==undefined&&code!==''){
   if(String(code).length<=12&&sameCode(code,this.config.code)){this.admitted.set(ip,this.now());this.failures.delete(ip);this.log(`Other computers · ${ip} connected with the code`);return null}
   this.failed(ip);this.note('code:'+ip,`Other computers · ${ip} sent a wrong code`);return {status:401,code:'wrong-code',error:'Wrong code: check the code in Settings → Other computers on the show computer.'}}
  return {status:401,code:'code',error:'This StageLight needs its code (Settings → Other computers on the show computer). HTTP: Authorization: Bearer <code> (MCP: LIGHTS_CODE). OSC: /stagelight/ping i:replyPort s:code. Wall video: ?code=<code>.'};
 }
 async request(req,res){
  const ip=normIP(req.socket.remoteAddress);
  // One request per connection: agents call a few times a second at most, and no pooled socket outlives a restart.
  res.shouldKeepAlive=false;
  // Browsers are never clients here: a web page open on a laptop on the show network must not reach the engine.
  if(req.headers.origin)return send(res,403,{error:'Browser requests are refused on this port'});
  const no=this.admit(ip,bearer(req.headers.authorization)??req.headers['x-stagelight-code']??null);
  if(no)return send(res,no.status,{error:no.error,code:no.code});
  this.seen(ip,'http');
  if(!this.route)return send(res,404,{error:'Not found'});
  return this.route(req,res,{ip});
 }
}
function send(res,status,body){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(body))}
