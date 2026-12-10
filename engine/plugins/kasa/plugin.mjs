// TP-Link Kasa plugin (docs/PLUGINS.md): Kasa plugs, switches, strip outlets and bulbs as on/off devices.
//
// Two ways to reach a device, best first:
// - Local (port 9999): a UDP broadcast every few seconds finds every legacy Kasa device on this network and reads its state in
//   the same reply, so state changes made at the plug or in the Kasa app show here within one poll. Switching is a TCP
//   request straight to the device (tens of milliseconds) and needs no internet and no account.
// - Cloud: the Kasa account (signed in once, kept in an owner-only file on this computer) lists every device, including newer
//   ones that do not answer locally, and relays commands to them. Used when a device is not found locally or its local
//   request fails.
// Every switch is confirmed by reading the device back (get_sysinfo) the same way it was sent: set() reports what the device
// says it is now, never what was asked. The host retries a switch that does not confirm.
import crypto from 'node:crypto';
import {Discovery,tcpRequest,KasaCloud,KasaCloudError,INFO,parseSysinfo,setCommand,replyError,kindOf,CLOUD} from './protocol.mjs';

const KIND_NAMES={plug:'Plug',switch:'Wall switch',dimmer:'Dimmer',bulb:'Bulb',lightstrip:'Light strip',outlet:'Strip outlet',strip:'Power strip'};
const iso=ms=>ms?new Date(ms).toISOString():null;

export function create(ctx){return new Kasa(ctx)}

class Kasa{
 constructor(ctx){
  const o=ctx.options??{};this.ctx=ctx;
  this.localPollMs=o.localPollMs??3000;this.cloudPollMs=o.cloudPollMs??60000;this.statePollMs=o.statePollMs??10000;this.timeout=o.timeoutMs??1500;
  // A device not heard locally for three polls (plus slack for a busy network) is no longer local.
  this.localStale=o.localStaleMs??this.localPollMs*3+2000;
  const saved=ctx.store.get()??{};this.cred={termId:saved.termId??crypto.randomUUID(),email:saved.email??null,password:saved.password??null,token:saved.token??null};
  if(!saved.termId)this.saveCred();
  this.cloud=new KasaCloud({base:o.cloudUrl??process.env.LIGHTS_KASA_CLOUD??CLOUD,fetch:o.fetch,termId:this.cred.termId,timeout:o.cloudTimeoutMs??10000});
  // LIGHTS_KASA_TARGETS=host:port,… replaces the broadcast with fixed addresses (development stand-ins, scripts/fake-kasa.mjs).
  const envTargets=process.env.LIGHTS_KASA_TARGETS?.split(',').map(t=>t.trim()).filter(Boolean).map(t=>{const [host,port]=t.split(':');return {host,port:+port||9999}});
  this.discovery=new Discovery((si,from)=>this.applyInfo(si,'local',from),{targets:o.discoveryTargets??envTargets??null,onError:e=>this.localError(e)});
  this.devices=new Map();this.watched=new Set();this.timers=[];this.sig='';this.closed=false;
  this.cloudState={state:this.signedIn?'connecting':'signed-out',error:null,lastOk:0};this.localState={state:'starting',error:null,lastReply:0};
 }
 get signedIn(){return !!(this.cred.email&&(this.cred.token||this.cred.password))}
 saveCred(){const {termId,email,password,token}=this.cred;this.ctx.store.set({termId,...(email?{email}:{}),...(password?{password}:{}),...(token?{token}:{})})}
 log(m){this.ctx.log(m)}

 async start(){
  try{await this.discovery.open();this.localState.state='listening';this.discovery.scan()}catch(e){this.localError(e)}
  const every=(ms,fn)=>{const t=setInterval(()=>{if(!this.closed)fn()},ms);t.unref?.();this.timers.push(t)};
  every(this.localPollMs,()=>{this.checkChanged();if(this.discovery.socket)this.discovery.scan();else this.discovery.open().then(()=>{this.localState={state:'listening',error:null,lastReply:this.localState.lastReply};this.discovery.scan()}).catch(e=>this.localError(e))});
  every(this.cloudPollMs,()=>{if(this.signedIn)this.refreshCloud().catch(()=>{})});
  every(this.statePollMs,()=>this.pollCloudStates().catch(()=>{}));
  if(this.signedIn)this.refreshCloud().catch(()=>{});
 }
 close(){this.closed=true;for(const t of this.timers)clearInterval(t);this.timers=[];this.discovery.close()}
 localError(e){const msg=e?.message??String(e);if(this.localState.error!==msg)this.log(`local network: ${msg}`);this.localState={...this.localState,state:'error',error:msg};this.checkChanged()}

 // ── Device records ──
 // A record per switchable thing: a plug, switch or bulb is its own unit; a power strip is a hidden unit with one record per
 // outlet (top = the strip's ID, child = the outlet's ID). local / cloud live on the unit.
 unit(rec){return rec.top===rec.id?rec:this.devices.get(rec.top)??rec}
 localFresh(u,now=Date.now()){return !!u.local&&now-u.local.seen<this.localStale}
 record(id,top=id){let r=this.devices.get(id);if(!r){r={id,top,child:top===id?null:id,kind:'plug',name:id,model:'',mac:'',on:null,via:null,stateAt:0,error:null,local:null,cloud:null};this.devices.set(id,r)}return r}
 applyInfo(si,via,from){
  const p=parseSysinfo(si);if(!p.id)return;const now=Date.now(),u=this.record(p.id);
  u.name=p.name;u.model=p.model||u.model;u.mac=p.mac||u.mac;u.kind=p.kind;
  if(via==='local'){u.local={address:from.address,port:from.port,seen:now};this.localState.lastReply=now;if(this.localState.state!=='listening')this.localState={state:'listening',error:null,lastReply:now}}
  if(p.kind==='strip'){for(const c of p.children){const r=this.record(c.id,p.id);r.kind='outlet';r.name=c.name;r.model=p.model;r.child=c.id;if(c.on!==null){r.on=c.on;r.via=via;r.stateAt=now}}}
  else if(p.on!==null){u.on=p.on;u.via=via;u.stateAt=now}
  this.checkChanged();
 }
 applyCloudList(list){
  const seen=new Set();
  for(const d of list){if(!d?.deviceId)continue;const u=this.record(String(d.deviceId));seen.add(u.id);
   u.cloud={appServerUrl:d.appServerUrl||null,online:d.status===1,deviceType:d.deviceType??''};
   if(!this.localFresh(u)){u.name=String(d.alias??u.name).slice(0,100);u.model=d.deviceModel??u.model;if(!u.stateAt&&u.kind!=='strip')u.kind=kindOf({model:d.deviceModel},d.deviceType)}}
  for(const u of this.devices.values())if(u.top===u.id&&u.cloud&&!seen.has(u.id))u.cloud=null;
  this.prune();this.checkChanged();
 }
 // Devices neither on this network nor in the account any more are dropped (with their outlets).
 prune(){const now=Date.now();for(const u of [...this.devices.values()])if(u.top===u.id&&!u.cloud&&!this.localFresh(u,now)&&!u.local)for(const r of [...this.devices.values()])if(r.top===u.id)this.devices.delete(r.id)}
 view(r,now=Date.now()){
  const u=this.unit(r),local=this.localFresh(u,now),cloud=u.cloud?.online===true,online=local||cloud;
  return {id:r.id,name:r.name,model:r.model,kind:r.kind,kindName:KIND_NAMES[r.kind]??r.kind,on:r.on,online,reach:local&&cloud?'local+cloud':local?'local':cloud?'cloud':u.cloud?'cloud-offline':'unreachable',...(local?{ip:u.local.address}:{}),...(r.top!==r.id?{strip:{id:u.id,name:u.name}}:{}),...(r.error?{error:r.error}:{})};
 }
 list(){const now=Date.now();return [...this.devices.values()].filter(r=>r.kind!=='strip').map(r=>this.view(r,now)).sort((a,b)=>a.name.localeCompare(b.name))}
 // Tell the host only when something it shows changed (state, online, name, reach): the desk's stream stays quiet otherwise.
 checkChanged(){const sig=JSON.stringify(this.list().map(d=>[d.id,d.name,d.on,d.online,d.reach,d.error??'']))+this.cloudState.state+this.localState.state;if(sig!==this.sig){this.sig=sig;this.ctx.changed()}}

 status(){const now=Date.now();return {signedIn:this.signedIn,account:this.cred.email,cloud:{state:this.cloudState.state,error:this.cloudState.error,lastOk:iso(this.cloudState.lastOk)},local:{state:this.localState.state,error:this.localState.error,devices:[...this.devices.values()].filter(u=>u.top===u.id&&this.localFresh(u,now)).length,lastReply:iso(this.localState.lastReply)}}}
 watch(ids){this.watched=new Set(ids)}

 // ── Account ──
 async login({email,password}={}){
  email=String(email??'').trim();password=String(password??'');if(!email||!password)throw Error('Enter the email and password of your Kasa account');
  this.cloudState={...this.cloudState,state:'connecting',error:null};
  try{const r=await this.cloud.login(email,password);this.cred={...this.cred,email,password,token:r.token};this.saveCred()}
  catch(e){this.cloudState={...this.cloudState,state:this.signedIn?this.cloudState.state:'signed-out',error:e.message};this.checkChanged();throw e}
  this.log(`signed in as ${email}`);await this.refreshCloud().catch(()=>{});return {account:email};
 }
 logout(){this.cred={termId:this.cred.termId,email:null,password:null,token:null};this.saveCred();for(const u of this.devices.values())u.cloud=null;this.prune();this.cloudState={state:'signed-out',error:null,lastOk:0};this.log('signed out');this.checkChanged()}
 async token(){if(this.cred.token)return this.cred.token;return this.relogin()}
 async relogin(){
  if(!this.cred.email||!this.cred.password)throw Error('Not signed in to Kasa: sign in on the Plugins page, or use devices on this network');
  try{const r=await this.cloud.login(this.cred.email,this.cred.password);this.cred.token=r.token;this.saveCred();return r.token}
  catch(e){if(e.auth){this.cred={...this.cred,password:null,token:null};this.saveCred();this.cloudState={...this.cloudState,state:'signed-out',error:e.message};this.log('the Kasa account no longer accepts the saved password: sign in again');this.checkChanged()}throw e}
 }
 // One cloud call with the saved token; an expired token is renewed once with the saved password and the call repeated.
 async cloudCall(fn){
  let t=await this.token();
  try{const r=await fn(t);this.cloudOk();return r}
  catch(e){if(e instanceof KasaCloudError&&e.expired){this.cred.token=null;t=await this.relogin();const r=await fn(t);this.cloudOk();return r}
   if(e instanceof KasaCloudError&&!e.status){this.cloudState={...this.cloudState,state:'unreachable',error:e.message};this.checkChanged()}else if(e instanceof KasaCloudError&&!e.offline&&e.code!==-20580){this.cloudState={...this.cloudState,state:'error',error:e.message};this.checkChanged()}throw e}
 }
 cloudOk(){this.cloudState={state:'ok',error:null,lastOk:Date.now()}}
 async refreshCloud(){
  if(!this.signedIn)return;const list=await this.cloudCall(t=>this.cloud.devices(t));this.applyCloudList(list);
  // First sight (to learn a strip's outlets and each state) or a device the show uses: read it through the cloud when it is
  // not on this network. At most four at a time.
  const units=[...this.devices.values()].filter(u=>u.top===u.id&&u.cloud?.online&&!this.localFresh(u)&&(!u.stateAt&&u.kind!=='strip'||this.isWatched(u)||u.kind==='strip'&&![...this.devices.values()].some(r=>r.top===u.id&&r.id!==u.id)));
  await this.each(units,u=>this.readCloud(u).catch(()=>{}));
 }
 isWatched(u){for(const id of this.watched){const r=this.devices.get(id);if(r&&this.unit(r)===u)return true}return false}
 async pollCloudStates(){if(!this.signedIn||!this.watched.size)return;const units=new Set();for(const id of this.watched){const r=this.devices.get(id);if(!r)continue;const u=this.unit(r);if(u.cloud?.online&&!this.localFresh(u))units.add(u)}await this.each([...units],u=>this.readCloud(u).catch(()=>{}))}
 async readCloud(u){const r=await this.cloudCall(t=>this.cloud.passthrough(t,{appServerUrl:u.cloud.appServerUrl,deviceId:u.id},INFO));const si=r?.system?.get_sysinfo;if(si)this.applyInfo({...si,deviceId:si.deviceId??u.id},'cloud');return si}
 async each(list,fn,n=4){const q=[...list];await Promise.all(Array.from({length:Math.min(n,q.length)},async()=>{while(q.length)await fn(q.shift())}))}

 // ── Discovery and state ──
 // refresh: scan the network now and wait for replies, and list the account again.
 async refresh(){if(this.discovery.socket){this.discovery.scan();setTimeout(()=>this.discovery.scan(),300).unref?.()}await Promise.all([new Promise(r=>setTimeout(r,900)),this.signedIn?this.refreshCloud().catch(()=>{}):null]);this.checkChanged();return this.list()}
 // Read one device's state now, the fastest way that works.
 async read(id){const r=this.devices.get(id);if(!r)throw Error(`Kasa device ${id} is not known: refresh the device list`);const u=this.unit(r);
  if(this.localFresh(u))try{const reply=await tcpRequest(u.local.address,u.local.port,INFO,{timeout:this.timeout});this.applyInfo(reply.system.get_sysinfo,'local',u.local);return this.view(r)}catch{}
  if(u.cloud?.online&&this.signedIn)await this.readCloud(u);return this.view(r)}

 // ── Switching ──
 // Switch a device and read it back the same way. Local first; the cloud when the device is not on this network or the local
 // request fails. Returns {on, confirmed, via}: on is what the device reports after the command.
 async set(id,on){
  const r=this.devices.get(id);if(!r)throw Error(`Kasa device ${id} is not known: refresh the device list (it may be unplugged or in another account)`);
  const u=this.unit(r),cmd=setCommand(r.kind,on,r.child),errors=[];
  if(this.localFresh(u)){
   try{const reply=await tcpRequest(u.local.address,u.local.port,cmd,{timeout:this.timeout});const bad=replyError(reply);if(bad)throw Error(bad);
    const info=await tcpRequest(u.local.address,u.local.port,INFO,{timeout:this.timeout});this.applyInfo(info.system.get_sysinfo,'local',u.local);r.error=null;this.checkChanged();return {on:r.on,confirmed:r.on===on,via:'local'}}
   catch(e){errors.push(`on this network: ${e.message}`);if(['ETIMEDOUT','ECONNREFUSED','EHOSTUNREACH','ENETUNREACH','ECONNRESET'].includes(e.code))u.local={...u.local,seen:0}}
  }
  if(u.cloud&&this.signedIn){
   try{if(!u.cloud.online)throw new KasaCloudError('it is offline in the Kasa cloud',-20571,200);
    const reply=await this.cloudCall(t=>this.cloud.passthrough(t,{appServerUrl:u.cloud.appServerUrl,deviceId:u.id},cmd));const bad=replyError(reply);if(bad)throw Error(bad);
    await this.readCloud(u);r.error=null;this.checkChanged();return {on:r.on,confirmed:r.on===on,via:'cloud'}}
   catch(e){if(e.offline)u.cloud={...u.cloud,online:false};errors.push(`through the Kasa cloud: ${e.message}`)}
  }
  if(!errors.length)errors.push(`not found on this network${this.signedIn?' and offline in the Kasa account':' (sign in to the Kasa account to reach it through the cloud)'}`);
  r.error=errors.join('; ');this.checkChanged();throw Error(`${r.name} could not be switched ${on?'on':'off'}: ${r.error}`);
 }
}
