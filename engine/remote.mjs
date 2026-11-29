// Remote access (docs/REMOTE-ACCESS.md): an opt-in second HTTP listener so an MCP client on another computer can drive this
// engine. Off by default. The desk's own server stays on 127.0.0.1 and keeps handing its session token only to this Mac;
// the remote listener never hands out a token. A remote request must come from an allowlisted IPv4 address or subnet AND
// carry the remote access key (Authorization: Bearer <key>). Only a SHA-256 hash of the key is kept, in
// <data>/remote-access.json (owner-only, per computer, never in the show, versions or exports); the key itself is shown
// once, when it is made. Remote callers can never run what only a person at the desk may (REMOTE_REFUSED), and live
// commands are refused while output is armed unless the operator allows it (allowLive).
// No TLS: the key and commands travel in clear. Use it on a trusted show network, or over a VPN (Tailscale, WireGuard)
// or an SSH tunnel from anywhere else.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import {COMMANDS} from './spec.mjs';
import {HUMAN_ONLY} from './assistant.mjs';
import {writeAtomic} from './safety.mjs';
export const DEFAULT_PORT=1462,KEY_PREFIX='slr_',CONNECTED_MS=30000,MAX_ALLOW=32;
// What a person at the show computer must do themselves. The assistant's HUMAN_ONLY set (arming output, resume, import,
// open, restore, performance lock, output and network set-up…) plus remote access set-up and the assistant's API key.
// schema (read-only) and agent.hello (the MCP heartbeat) stay open: a remote MCP client needs them.
export const REMOTE_REFUSED=new Set([...[...HUMAN_ONLY].filter(k=>!['schema','agent.hello'].includes(k)),'remote.configure','assistant.configure']);
export function remoteRefusal(name,{armed=false,allowLive=false}={}){
 if(REMOTE_REFUSED.has(name))return `Refused: ${name} can only be done at the show computer, never over remote access.`;
 if(COMMANDS[name]?.live&&armed&&!allowLive)return `Refused: physical output is armed and the operator has not let remote computers change the live rig. Build and preview instead (lights_preview_cue is visualizer only), or ask the operator to turn on "Let remote computers run the live rig" in Settings → Remote access.`;
 return null;
}
export const normIP=a=>String(a??'').replace(/^::ffff:/i,'');
const v4=s=>{const m=/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);if(!m)return null;const p=m.slice(1).map(Number);if(p.some(x=>x>255))return null;return ((p[0]<<24)>>>0)+(p[1]<<16)+(p[2]<<8)+p[3]};
// One allowlist entry: "*" (any address, not recommended), an IPv4 address, or an IPv4 subnet in CIDR form (10.0.0.0/24).
export function parseAllow(entry){
 const s=String(entry??'').trim();if(s==='*')return {entry:s,any:true};
 const [ip,bits,...rest]=s.split('/'),base=v4(ip),n=bits===undefined?32:Number(bits);
 if(rest.length||base===null||!Number.isInteger(n)||n<0||n>32||(bits!==undefined&&!/^\d{1,2}$/.test(bits)))throw Error(`"${s.slice(0,60)}" is not an IPv4 address or subnet (like 192.168.1.20 or 10.0.0.0/24)`);
 const mask=n===0?0:(0xffffffff<<(32-n))>>>0;return {entry:n===32?ip:`${ip}/${n}`,base:(base&mask)>>>0,mask};
}
export function allowed(list,ip){const a=v4(normIP(ip));if(a===null)return false;return list.some(e=>{try{const p=parseAllow(e);return p.any||((a&p.mask)>>>0)===p.base}catch{return false}})}
const hash=k=>crypto.createHash('sha256').update(String(k)).digest();
const bearer=h=>{const m=/^Bearer\s+(\S+)$/i.exec(String(h??''));return m?m[1]:null};
const localIPv4=()=>Object.entries(os.networkInterfaces()).flatMap(([name,list])=>(list??[]).filter(i=>i.family==='IPv4'||i.family===4).map(i=>({name,address:i.address,internal:i.internal})));
export class RemoteAccess{
 // route(req,res,ctx) answers an admitted request (server.mjs): ctx = {ip}. portOverride (LIGHTS_REMOTE_PORT) wins over the saved port.
 constructor({dataDir=null,portOverride=null,log=()=>{},route=null,now=()=>Date.now(),interfaces=localIPv4}={}){
  Object.assign(this,{log,route,now,interfaces});this.portOverride=portOverride;
  this.file=dataDir?path.join(dataDir,'remote-access.json'):null;
  this.config={enabled:false,port:DEFAULT_PORT,bind:'0.0.0.0',allow:[],allowLive:false,keyHash:null,keyHint:null,keyCreatedAt:null};
  try{if(this.file&&fs.existsSync(this.file)){const c=JSON.parse(fs.readFileSync(this.file,'utf8'));for(const k of Object.keys(this.config))if(c[k]!==undefined)this.config[k]=c[k];if(!Array.isArray(this.config.allow))this.config.allow=[]}}
  catch{this.config.enabled=false;this.log('Remote access settings could not be read: remote access stays off until it is set up again.')}
  this.server=null;this.listening=false;this.error=null;this.retry=null;this.clients=new Map();this.failures=new Map();this.lastAccess=null;this.noted=new Map();
  this.counts={commands:0,refused:0,badKey:0,blocked:0};
 }
 get port(){return this.portOverride??this.config.port}
 // Owner-only. It holds only the key's hash, never the key.
 save(){if(!this.file)return;writeAtomic(this.file,JSON.stringify(this.config,null,1));try{fs.chmodSync(this.file,0o600)}catch{}}
 status(){
  const now=this.now(),addresses=this.interfaces().filter(i=>!i.internal&&(this.config.bind==='0.0.0.0'||i.address===this.config.bind)).map(i=>({name:i.name,address:i.address,url:`http://${i.address}:${this.port}`}));
  const clients=[...this.clients.values()].sort((a,b)=>b.lastSeen-a.lastSeen).map(c=>({ip:c.ip,client:c.client??null,connected:now-c.lastSeen<CONNECTED_MS,firstSeen:new Date(c.firstSeen).toISOString(),lastSeen:new Date(c.lastSeen).toISOString(),commands:c.commands,refused:c.refused,lastCommand:c.lastCommand??null}));
  const c=this.config;
  return {enabled:c.enabled,listening:this.listening,error:this.error,bind:c.bind,port:this.port,...(this.portOverride?{portFromEnv:true}:{}),addresses,allow:[...c.allow],allowLive:!!c.allowLive,hasKey:!!c.keyHash,keyHint:c.keyHint?'…'+c.keyHint:null,keyCreatedAt:c.keyCreatedAt,
   clients,connected:clients.filter(x=>x.connected).length,lastAccess:this.lastAccess,counts:{...this.counts},
   note:c.enabled?`Remote MCP: on the other computer set LIGHTS_URL=${addresses[0]?.url??`http://<this Mac's IP>:${this.port}`} and LIGHTS_KEY=<the key> for mcp/server.mjs. No TLS: the key travels in clear, so use a trusted show network, a VPN (Tailscale) or an SSH tunnel. The key is shown only when it is made; regenerate it if it is lost.`:'Remote access is off: only this Mac can drive the engine. To drive it from another computer without opening anything, run mcp/server.mjs on this Mac over ssh (docs/REMOTE-ACCESS.md).'};
 }
 newKey(){const key=KEY_PREFIX+crypto.randomBytes(32).toString('base64url');this.config.keyHash=hash(key).toString('hex');this.config.keyHint=key.slice(-4);this.config.keyCreatedAt=new Date(this.now()).toISOString();return key}
 verifyKey(key){if(!key||!this.config.keyHash||typeof key!=='string'||key.length>200)return false;const want=Buffer.from(this.config.keyHash,'hex');return want.length===32&&crypto.timingSafeEqual(hash(key),want)}
 // Changes from remote.configure. Returns {key} only when a new key was made: it is never readable again.
 async configure(args,{locked=false}={}){
  const c=this.config,next={...c,allow:[...c.allow]};
  const opening=args.enabled===true||args.allow!==undefined||args.regenerate||args.bind!==undefined||args.port!==undefined||args.allowLive===true;
  if(locked&&opening)throw Error('The performance lock is on: unlock it to change remote access. Turning it off always works.');
  if(args.allow!==undefined){if(args.allow.length>MAX_ALLOW)throw Error(`At most ${MAX_ALLOW} allowlist entries`);next.allow=[...new Set(args.allow.map(e=>parseAllow(e).entry))]}
  if(args.bind!==undefined){const b=args.bind.trim();if(b!=='0.0.0.0'&&!this.interfaces().some(i=>i.address===b))throw Error(`${b} is not an IPv4 address of this Mac. Use 0.0.0.0 (every network) or one of: ${this.interfaces().map(i=>i.address).join(', ')}`);next.bind=b}
  if(args.port!==undefined)next.port=args.port;
  if(args.allowLive!==undefined)next.allowLive=args.allowLive;
  if(args.enabled!==undefined)next.enabled=args.enabled;
  if(next.enabled&&!next.allow.length)throw Error('Add the address or subnet of the computer that will connect (allow) before turning remote access on, like 192.168.1.20, 10.0.0.0/24, or 100.64.0.0/10 for every Tailscale device.');
  Object.assign(c,next);let key;
  if(args.regenerate||(c.enabled&&!c.keyHash)){key=this.newKey();this.clients.clear()}
  this.save();await this.apply();
  const parts=[args.enabled!==undefined&&`remote access ${c.enabled?'on':'off'}`,args.allow!==undefined&&`allowlist ${c.allow.join(', ')||'empty'}`,args.bind!==undefined&&`bind ${c.bind}`,args.port!==undefined&&`port ${c.port}`,args.allowLive!==undefined&&`live rig ${c.allowLive?'allowed':'not allowed'}`,key&&`new key …${c.keyHint}`].filter(Boolean);
  this.log('Remote access · '+(parts.join(' · ')||'unchanged'));
  return key?{key}:{};
 }
 // Starts or stops the listener to match the settings. A failed listen (port taken, a VPN address not up yet) is reported in
 // status and tried again every 10 s while remote access is on; it never stops the engine.
 async apply(){
  clearTimeout(this.retry);this.retry=null;const want=this.config.enabled?`${this.config.bind}:${this.port}`:null;
  if(this.server&&this.serverAt===want&&(this.listening||this.starting))return;
  await this.stop();if(!want)return;
  const server=http.createServer((req,res)=>this.request(req,res).catch(e=>{try{if(!res.headersSent)send(res,500,{error:e.message});else res.destroy()}catch{}}));
  server.on('clientError',(e,socket)=>{try{socket.destroy()}catch{}});server.requestTimeout=60000;server.headersTimeout=15000;
  this.server=server;this.serverAt=want;this.starting=true;
  await new Promise(resolve=>{server.once('error',e=>{this.starting=false;this.listening=false;this.error=e.message;if(this.server===server)this.server=null;this.log(`Remote access cannot listen on ${want}: ${e.message} (trying again every 10 s)`);this.retry=setTimeout(()=>this.apply().catch(()=>{}),10000);this.retry.unref?.();resolve()});
   server.listen(this.port,this.config.bind,()=>{this.starting=false;this.listening=true;this.error=null;this.log(`Remote access listening on ${want}`);resolve()})});
 }
 async stop(){const s=this.server;this.server=null;this.serverAt=null;this.listening=false;this.starting=false;if(s){s.closeAllConnections?.();await new Promise(r=>s.close(()=>r()))}}
 async close(){clearTimeout(this.retry);this.retry=null;await this.stop()}
 // One audit line per kind of refusal per address per minute, so a scanner cannot flood the audit log.
 note(key,message){const now=this.now(),last=this.noted.get(key);if(last&&now-last<60000)return;if(this.noted.size>500)this.noted.clear();this.noted.set(key,now);this.log(message)}
 client(ip){let c=this.clients.get(ip);if(!c){if(this.clients.size>200)this.clients.delete(this.clients.keys().next().value);c={ip,firstSeen:this.now(),lastSeen:this.now(),commands:0,refused:0};this.clients.set(ip,c)}return c}
 // Called by the engine for every admitted remote command, after its policy check.
 record(ip,command,{ok=true,client}={}){const c=this.client(ip);c.lastSeen=this.now();if(client)c.client=client;if(command!=='agent.hello'){c.lastCommand=command;c.commands++;this.counts.commands++;this.lastAccess={ip,at:new Date(this.now()).toISOString(),command}}if(!ok){c.refused++;this.counts.refused++}}
 lockedOut(ip){const f=this.failures.get(ip);return !!f&&f.until>this.now()}
 failed(ip){const now=this.now(),f=this.failures.get(ip)??{n:0,since:now,until:0};if(now-f.since>60000){f.n=0;f.since=now}f.n++;if(f.n>=5){f.until=now+60000;f.n=0;f.since=now;this.log(`Remote access · ${ip} sent 5 wrong keys in a minute: refused for 60 s`)}if(this.failures.size>500)this.failures.clear();this.failures.set(ip,f)}
 async request(req,res){
  const ip=normIP(req.socket.remoteAddress);
  // One request per connection: agents call a few times a second at most, and no pooled socket outlives a restart or a new key.
  res.shouldKeepAlive=false;
  if(!this.config.enabled)return send(res,503,{error:'Remote access is off on the show computer'});
  if(!allowed(this.config.allow,ip)){this.counts.blocked++;this.note('ip:'+ip,`Remote access · refused ${ip}: not in the allowlist`);return send(res,403,{error:`This computer (${ip}) is not in StageLight's remote access allowlist. Add it on the show computer: Settings → Remote access.`})}
  // Browsers are never remote clients: a page on an allowlisted laptop must not reach the engine with a guessed key.
  if(req.headers.origin)return send(res,403,{error:'Browser requests are refused on the remote access port'});
  if(this.lockedOut(ip))return send(res,429,{error:'Too many wrong keys from this computer: wait a minute and check LIGHTS_KEY'});
  if(!this.verifyKey(bearer(req.headers.authorization))){this.counts.badKey++;this.failed(ip);this.note('key:'+ip,`Remote access · ${ip} sent a missing or wrong key`);return send(res,401,{error:'Missing or wrong remote access key (send Authorization: Bearer <key>; regenerating the key on the show computer stops the old one)'})}
  this.failures.delete(ip);this.client(ip).lastSeen=this.now();
  if(!this.route)return send(res,404,{error:'Not found'});
  return this.route(req,res,{ip});
 }
}
function send(res,status,body){res.writeHead(status,{'content-type':'application/json','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(JSON.stringify(body))}
