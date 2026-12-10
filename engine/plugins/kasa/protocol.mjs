// TP-Link Kasa wire protocols (docs/PLUGINS.md). No npm dependencies: node:net / node:dgram for the local protocol, fetch for
// the cloud. Nothing here keeps state: the plugin (plugin.mjs) owns devices, timers and retries.
//
// Local ("legacy" Kasa protocol, port 9999): JSON encrypted with TP-Link's autokey XOR (first key 171, each ciphertext byte
// is the next key). Over UDP the payload is sent as is (a broadcast get_sysinfo is how devices are found and how their
// state is read in one packet each); over TCP it carries a 4-byte big-endian length first. Newer Kasa hardware (KLAP
// firmware, Matter models) does not answer on 9999: those are reached through the cloud only.
//
// Cloud (the protocol the operator's earlier smartthings app used through the tplink-cloud-api package): POST JSON to
// wap.tplinkcloud.com: login → token, getDeviceList → devices with their appServerUrl and online status, and passthrough →
// the same JSON commands as the local protocol, relayed to the device by TP-Link.
import dgram from 'node:dgram';
import net from 'node:net';
import os from 'node:os';

export const PORT=9999;
export const CLOUD='https://wap.tplinkcloud.com';

export function encrypt(text){const b=Buffer.from(text,'utf8'),out=Buffer.alloc(b.length);let k=171;for(let i=0;i<b.length;i++){out[i]=b[i]^k;k=out[i]}return out}
export function decrypt(buf){const out=Buffer.alloc(buf.length);let k=171;for(let i=0;i<buf.length;i++){out[i]=buf[i]^k;k=buf[i]}return out.toString('utf8')}
export function frame(text){const p=encrypt(text),h=Buffer.alloc(4);h.writeUInt32BE(p.length);return Buffer.concat([h,p])}

export const INFO={system:{get_sysinfo:{}}};
const fail=(message,code)=>Object.assign(Error(message),{code});

// One request over TCP: connect, send, read one length-prefixed reply, close. Kasa devices take one request per connection
// reliably; keeping sockets open is what makes older firmware stop answering.
export function tcpRequest(host,port,command,{timeout=1500}={}){
 return new Promise((resolve,reject)=>{
  let buf=Buffer.alloc(0),done=false;const s=net.createConnection({host,port});
  const finish=(err,value)=>{if(done)return;done=true;clearTimeout(timer);s.destroy();err?reject(err):resolve(value)};
  const timer=setTimeout(()=>finish(fail(`no answer from ${host} within ${timeout} ms`,'ETIMEDOUT')),timeout);
  s.on('connect',()=>s.write(frame(JSON.stringify(command))));
  s.on('data',d=>{buf=Buffer.concat([buf,d]);if(buf.length<4)return;const n=buf.readUInt32BE(0);if(n>1<<20)return finish(fail('reply too large from '+host,'EPROTO'));
   if(buf.length>=4+n)try{finish(null,JSON.parse(decrypt(buf.subarray(4,4+n))))}catch{finish(fail('unreadable reply from '+host,'EPROTO'))}});
  s.on('error',e=>finish(fail(e.code==='ECONNREFUSED'?`${host} refused the connection`:e.code==='EHOSTUNREACH'||e.code==='ENETUNREACH'?`${host} cannot be reached from this computer`:e.message,e.code)));
  s.on('close',()=>finish(fail(`${host} closed the connection without answering`,'ECONNRESET')));
 });
}

// Where a discovery broadcast goes: every IPv4 network this computer is on (its directed broadcast address, which macOS
// needs when it has several adapters), plus the limited broadcast.
export function broadcastAddresses(){
 const out=new Set();
 for(const list of Object.values(os.networkInterfaces()))for(const a of list??[]){
  if(a.family!=='IPv4'&&a.family!==4||a.internal||!a.netmask)continue;
  const ip=a.address.split('.').map(Number),mask=a.netmask.split('.').map(Number);if(ip.length!==4||mask.length!==4)continue;
  out.add(ip.map((v,i)=>(v|(~mask[i]&255))&255).join('.'));
 }
 out.add('255.255.255.255');return [...out];
}

// The discovery socket stays open while the plugin is on: one get_sysinfo per broadcast address every few seconds, and
// every legacy device on the network answers with its whole state. onReply(sysinfo, {address, port}).
export class Discovery{
 constructor(onReply,{targets=null,onError=()=>{}}={}){this.onReply=onReply;this.targets=targets;this.onError=onError;this.socket=null;this.payload=encrypt(JSON.stringify(INFO))}
 open(){
  if(this.socket)return Promise.resolve();
  return new Promise((resolve,reject)=>{const s=dgram.createSocket({type:'udp4',reuseAddr:true});
   s.on('message',(msg,rinfo)=>{let reply;try{reply=JSON.parse(decrypt(msg))}catch{return}const si=reply?.system?.get_sysinfo;if(si&&typeof si==='object'&&!si.err_code)this.onReply(si,{address:rinfo.address,port:rinfo.port})});
   s.on('error',e=>{if(!this.socket){reject(e);return}this.onError(e)});
   s.bind(0,()=>{try{s.setBroadcast(true)}catch{}this.socket=s;resolve()});
  });
 }
 scan(){if(!this.socket)return;const targets=this.targets??broadcastAddresses().map(host=>({host,port:PORT}));
  for(const t of targets)this.socket.send(this.payload,t.port??PORT,t.host,e=>{if(e&&!['EHOSTUNREACH','ENETUNREACH','EADDRNOTAVAIL','EACCES'].includes(e.code))this.onError(e)})}
 close(){try{this.socket?.close()}catch{}this.socket=null}
}

// What a get_sysinfo reply says, whichever way it came: id, name, model, mac, kind, on (null when the reply has no state),
// and the outlets of a power strip as children with full IDs.
export function kindOf(si,deviceType=''){
 const t=String(si?.mic_type??si?.type??deviceType??'').toUpperCase(),model=String(si?.model??'');
 if(Array.isArray(si?.children)&&si.children.length)return 'strip';
 if(t.includes('BULB')||si?.light_state)return /^KL4/i.test(model)?'lightstrip':'bulb';
 if(si?.brightness!==undefined)return 'dimmer';
 if(/^HS2|^KS2|^ES2/i.test(model))return 'switch';
 return 'plug';
}
export const childId=(deviceId,id)=>{const s=String(id);return s.length<=2?deviceId+s.padStart(2,'0'):s};
export function parseSysinfo(si){
 const kind=kindOf(si),id=String(si.deviceId??''),on=kind==='bulb'||kind==='lightstrip'?(si.light_state?.on_off===undefined?null:si.light_state.on_off===1):si.relay_state===undefined?null:si.relay_state===1;
 return {id,name:String(si.alias??si.dev_name??id).slice(0,100),model:String(si.model??''),mac:String(si.mac??si.mic_mac??si.ethernet_mac??''),kind,on:kind==='strip'?null:on,
  children:kind==='strip'?si.children.map(c=>({id:childId(id,c.id),name:String(c.alias??c.id).slice(0,100),on:c.state===undefined?null:c.state===1})):[]};
}

// The command that switches one device (or one outlet of a strip) on or off.
export function setCommand(kind,on,child){
 const v=on?1:0;
 if(kind==='bulb')return {'smartlife.iot.smartbulb.lightingservice':{transition_light_state:{on_off:v,transition_period:0}}};
 if(kind==='lightstrip')return {'smartlife.iot.lightStrip':{set_light_state:{on_off:v,transition:0}}};
 return {...(child?{context:{child_ids:[child]}}:{}),system:{set_relay_state:{state:v}}};
}
// A reply's own error (err_code other than 0), e.g. a command the model does not know.
export function replyError(reply){
 for(const mod of Object.values(reply??{}))if(mod&&typeof mod==='object')for(const r of Object.values(mod))if(r&&typeof r==='object'&&r.err_code)return `the device refused it (${r.err_msg??'error '+r.err_code})`;
 return null;
}

// ── Cloud ──
const CLOUD_MESSAGES={'-20651':'The Kasa sign-in has expired','-20601':'Kasa did not accept that email and password','-20600':'Kasa did not accept that email and password','-20675':'Kasa says this account does not exist','-20571':'The device is offline in the Kasa cloud','-20580':'This device is not in the signed-in Kasa account','-20002':'The Kasa cloud refused the request'};
export class KasaCloudError extends Error{constructor(message,code,status){super(message);this.code=code;this.status=status}get expired(){return this.code===-20651}get auth(){return [-20601,-20600,-20675].includes(this.code)}get offline(){return this.code===-20571}}
export class KasaCloud{
 constructor({base=CLOUD,fetch:fetcher=(...a)=>globalThis.fetch(...a),termId,timeout=10000}={}){this.base=base.replace(/\/$/,'');this.fetch=fetcher;this.termId=termId;this.timeout=timeout}
 async call(url,body,token){
  const q=new URLSearchParams({appName:'Kasa_Android',termID:this.termId,appVer:'1.4.4.607',ospf:'Android+6.0.1',netType:'wifi',locale:'en_US',...(token?{token}:{})});
  let res;try{res=await this.fetch(url+(url.includes('?')?'&':'?')+q,{method:'POST',headers:{'content-type':'application/json','user-agent':'Dalvik/2.1.0 (Linux; U; Android 6.0.1; A0001 Build/M4B30X)'},body:JSON.stringify(body),signal:AbortSignal.timeout?.(this.timeout)})}
  catch(e){throw new KasaCloudError(`The Kasa cloud cannot be reached (${e.name==='TimeoutError'?'timed out':e.cause?.code??e.message}). Check this computer's internet connection.`,0,0)}
  const text=await res.text().catch(()=>'');let j=null;try{j=JSON.parse(text)}catch{}
  if(!j)throw new KasaCloudError(`The Kasa cloud sent an unreadable reply (HTTP ${res.status})`,0,res.status);
  if(j.error_code!==0){const code=Number(j.error_code);throw new KasaCloudError(`${CLOUD_MESSAGES[code]??'The Kasa cloud returned an error'}${j.msg?' ('+String(j.msg).slice(0,160)+')':''}`,code,res.status)}
  return j.result??{};
 }
 async login(email,password){const r=await this.call(this.base,{method:'login',params:{appType:'Kasa_Android',cloudUserName:email,cloudPassword:password,terminalUUID:this.termId}});if(!r.token)throw new KasaCloudError('The Kasa cloud signed in but sent no token',0,200);return {token:r.token,account:r.email??email}}
 async devices(token){const r=await this.call(this.base,{method:'getDeviceList'},token);return Array.isArray(r.deviceList)?r.deviceList:[]}
 async passthrough(token,{appServerUrl,deviceId},command){
  const r=await this.call(appServerUrl||this.base,{method:'passthrough',params:{deviceId,requestData:JSON.stringify(command)}},token);
  try{return typeof r.responseData==='string'?JSON.parse(r.responseData):r.responseData??{}}catch{throw new KasaCloudError('The device sent an unreadable reply through the Kasa cloud',0,200)}
 }
}
