// Plugins (docs/PLUGINS.md): optional code that adds devices StageLight does not drive over DMX, such as smart plugs, as
// fixtures of profile "switch". A switch fixture is on while its intensity is above zero, so groups, the programmer,
// cues, scenes, masters, kills and blackout all work on it unchanged.
//
// A plugin is a folder with plugin.json (manifest: id, name, version, kind, entry, account fields) and its entry module,
// which exports create(ctx) → {start, close, status, list, refresh, read, set, watch, login?, logout?}. Built-in plugins
// live in engine/plugins/<id>/ (shipped with the app); the operator's own in <data>/plugins/<id>/. A plugin is imported only
// while it is turned on (show.settings.plugins.<id>.enabled, per computer like the other settings): when none is on, no
// plugin code runs and the engine tick does nothing for them. Accounts live in <data>/plugin-accounts/<id>.json (owner-only),
// never in the show, versions, exports or the log.
//
// The host owns the show side, so every plugin behaves the same:
// - Switches follow the show only while output is armed (the same consent as DMX). Arming switches on what the show has lit
//   and never switches anything off; after that every change of a switch fixture's on/off state is sent. A switch fixture
//   patched while armed takes the show's state as it is, without switching the device.
// - One command at a time per device, at most one a second (a strobe never chatters a relay), the latest state wins, and a
//   switch is retried (three tries, backing off) until the device reads back the state that was asked.
// - plugin.switch sends straight away, armed or not, and also sets the programmer so the show and the device agree.
// - runtime.switches carries each switch fixture's reported state (on, online, pending, error) and runtime.health names
//   devices that are offline or did not switch.
import fs from 'node:fs';
import path from 'node:path';
import {pathToFileURL,fileURLToPath} from 'node:url';
import {writeAtomic} from './safety.mjs';

export const SWITCH='switch';
// On above 1/255: any visible level is "on", so a fade turns a switch on at its start and off at its end, and the grand
// master or a group limit never switches a device off unless it is at zero.
export const ON_LEVEL=1/255;
const BUILTIN_DIR=fileURLToPath(new URL('./plugins/',import.meta.url));
const PLUGIN_ID=/^[a-z0-9][a-z0-9-]{0,39}$/;
const KINDS=['switches'];

function readManifest(dir,builtIn){
 const file=path.join(dir,'plugin.json'),m=JSON.parse(fs.readFileSync(file,'utf8'));
 if(!m||typeof m!=='object'||!PLUGIN_ID.test(m.id??''))throw Error(`${file}: id must be lowercase letters, digits and dashes`);
 if(m.id!==path.basename(dir))throw Error(`${file}: id "${m.id}" must match its folder name`);
 if(typeof m.name!=='string'||!m.name.trim())throw Error(`${file}: needs a name`);
 if(!KINDS.includes(m.kind??'switches'))throw Error(`${file}: kind must be one of ${KINDS.join(', ')}`);
 const entry=m.entry??'plugin.mjs';if(entry.includes('..')||path.isAbsolute(entry))throw Error(`${file}: entry must be a file in the plugin folder`);
 const fields=(m.account?.fields??[]).filter(f=>f&&/^[a-zA-Z][a-zA-Z0-9]{0,30}$/.test(f.key??'')).map(f=>({key:f.key,label:String(f.label??f.key).slice(0,60),type:['text','email','password','number'].includes(f.type)?f.type:'text',required:!!f.required,secret:!!f.secret||f.type==='password'}));
 return {id:m.id,name:m.name.slice(0,60),version:String(m.version??'0.0.0').slice(0,20),kind:m.kind??'switches',description:String(m.description??'').slice(0,400),entry,dir,builtIn,...(m.account?{account:{title:String(m.account.title??'Account').slice(0,60),note:String(m.account.note??'').slice(0,400),fields}}:{})};
}
function listFolders(dir){try{return fs.readdirSync(dir,{withFileTypes:true}).filter(d=>d.isDirectory()&&fs.existsSync(path.join(dir,d.name,'plugin.json'))).map(d=>path.join(dir,d.name))}catch{return []}}

export class PluginHost{
 constructor(engine,{dir=null,options={},minInterval=1000,retries=3,backoff=1000,builtInDir=BUILTIN_DIR}={}){
  this.engine=engine;this.options=options;this.minInterval=minInterval;this.retries=retries;this.backoff=backoff;this.builtInDir=builtInDir;
  this.userDir=dir?path.join(dir,'plugins'):null;this.accountsDir=dir?path.join(dir,'plugin-accounts'):null;
  this.loaded=new Map();this.links=new Map();this.memory=new Map();this.version=1;this.armed=false;this.closed=false;this.syncing=Promise.resolve();
 }
 // ── Catalog and lifecycle ──
 catalog(){
  if(!this.builtIns){this.builtIns=new Map();for(const d of listFolders(this.builtInDir))try{const m=readManifest(d,true);this.builtIns.set(m.id,m)}catch(e){this.engine.log('Plugin: '+e.message)}}
  const out=new Map(this.builtIns);this.problems=[];
  if(this.userDir)for(const d of listFolders(this.userDir))try{const m=readManifest(d,false);if(out.has(m.id))this.problems.push(`${d}: a built-in plugin is already called ${m.id}`);else out.set(m.id,m)}catch(e){this.problems.push(e.message)}
  return out;
 }
 manifest(id){const m=this.catalog().get(id);if(!m)throw Error(`Unknown plugin ${id}. Installed: ${[...this.catalog().keys()].join(', ')||'none'}`);return m}
 enabled(id){return !!this.engine.show.settings.plugins?.[id]?.enabled}
 // Load the plugins that are on and close the ones that are off. One sync at a time.
 sync(){return this.syncing=this.syncing.then(()=>this.doSync()).catch(e=>this.engine.log('Plugins: '+e.message))}
 async doSync(){
  if(this.closed)return;const cat=this.catalog();
  for(const [id,m] of cat){const want=this.enabled(id),have=this.loaded.get(id);if(want&&!have)await this.load(m);else if(!want&&have)this.unload(id)}
  for(const id of [...this.loaded.keys()])if(!cat.has(id))this.unload(id);
  this.watchAll();
 }
 async load(m){
  const entry={manifest:m,instance:null,error:null};this.loaded.set(m.id,entry);
  try{const mod=await import(pathToFileURL(path.join(m.dir,m.entry)).href+(m.builtIn?'':'?v='+Date.now()));
   if(typeof mod.create!=='function')throw Error('its entry module must export create(ctx)');
   const inst=await mod.create(this.context(m));for(const fn of ['status','list','set'])if(typeof inst?.[fn]!=='function')throw Error(`create(ctx) must return an object with ${fn}()`);
   if(!this.loaded.has(m.id)||this.closed){inst.close?.();return}
   entry.instance=inst;await inst.start?.();this.engine.log(`Plugin on · ${m.name} ${m.version}`);
  }catch(e){entry.error=e.message;this.engine.log(`Plugin ${m.name} could not start: ${e.message}`)}
  this.bump();
 }
 unload(id){const e=this.loaded.get(id);this.loaded.delete(id);try{e?.instance?.close?.()}catch{}if(e)this.engine.log(`Plugin off · ${e.manifest.name}`);this.bump()}
 close(){this.closed=true;for(const id of [...this.loaded.keys()])this.unload(id);for(const l of this.links.values())clearTimeout(l.timer)}
 instance(id){const m=this.manifest(id),e=this.loaded.get(id);if(e?.error)throw Error(`The ${m.name} plugin could not start: ${e.error}`);if(!e?.instance)throw Error(`The ${m.name} plugin is off on this computer: turn it on in ☰ → Plugins (plugin.enable).`);return e.instance}
 context(m){return {id:m.id,name:m.name,options:this.options[m.id]??{},store:this.store(m.id),log:msg=>this.engine.log(`${m.name}: ${msg}`),changed:()=>this.bump()}}
 // Owner-only account file per plugin, written whole then renamed. Without a data folder (tests) it lives in memory.
 store(id){
  const file=this.accountsDir&&path.join(this.accountsDir,id+'.json');
  return {get:()=>{if(!file)return structuredClone(this.memory.get(id)??null);try{return JSON.parse(fs.readFileSync(file,'utf8'))}catch{return null}},
   set:v=>{if(!file){this.memory.set(id,structuredClone(v));return}fs.mkdirSync(this.accountsDir,{recursive:true,mode:0o700});writeAtomic(file,JSON.stringify(v,null,1),0o600);try{fs.chmodSync(file,0o600)}catch{}}};
 }
 bump(){this.version++}

 // ── Switch fixtures ──
 index(){
  const fx=this.engine.show.fixtures;if(this.idx?.fixtures===fx)return this.idx;
  const byId=new Map();for(const f of fx)if(f.profile===SWITCH&&f.device)byId.set(f.id,f);
  for(const id of [...this.links.keys()])if(!byId.has(id)){clearTimeout(this.links.get(id).timer);this.links.delete(id)}
  this.idx={fixtures:fx,byId};this.watchAll();this.bump();return this.idx;
 }
 // Tell each plugin which of its devices the show uses, so it can read those more often.
 watchAll(){const by={};for(const f of this.idx?.byId.values()??[])(by[f.device.plugin]??=[]).push(f.device.id);for(const [id,e] of this.loaded)try{e.instance?.watch?.(by[id]??[])}catch{}}
 // Called by the engine tick with the final output frames. Costs nothing when the show has no switch fixtures.
 frame(frames,armed,blackout){
  const idx=this.index();const arming=armed&&!this.armed;if(this.armed!==armed){this.armed=armed;this.bump()}
  if(!idx.byId.size)return;
  for(const s of frames){const f=idx.byId.get(s.id);if(!f)continue;
   if(blackout&&f.device.onBlackout==='hold')continue;
   const want=s.intensity>ON_LEVEL;let l=this.links.get(s.id);
   if(!l||l.plugin!==f.device.plugin||l.device!==f.device.id){if(l)clearTimeout(l.timer);l={id:f.id,plugin:f.device.plugin,device:f.device.id,seen:want,want:null,busy:false,done:true,attempts:0,error:null,lastSend:-Infinity,timer:null,via:null};this.links.set(f.id,l);this.bump();if(arming&&want&&this.state(l)?.on!==true)this.drive(l,true);continue}
   if(arming){if(want&&this.state(l)?.on!==true)this.drive(l,true);l.seen=want;continue}
   if(want!==l.seen){l.seen=want;if(armed)this.drive(l,want)}
  }
 }
 // The device's reported state, from the plugin's list (cached until something changes).
 devices(id){const c=this.devCache;if(c?.version!==this.version){this.devCache={version:this.version,maps:new Map()}}const maps=this.devCache.maps;
  if(!maps.has(id)){const inst=this.loaded.get(id)?.instance;let list=[];try{list=inst?inst.list():[]}catch{}maps.set(id,new Map(list.map(d=>[d.id,d])))}return maps.get(id)}
 state(l){return this.devices(l.plugin).get(l.device)??null}
 drive(l,on){l.want=on;l.attempts=0;l.error=null;l.done=false;clearTimeout(l.timer);l.timer=null;this.bump();this.pump(l)}
 pump(l){
  if(l.busy||l.want===null||l.done||this.closed||this.links.get(l.id)!==l)return;
  const e=this.loaded.get(l.plugin),inst=e?.instance;
  if(!inst){l.done=true;l.error=`the ${e?.manifest.name??this.catalog().get(l.plugin)?.name??l.plugin} plugin is off on this computer`;this.bump();return}
  const wait=l.lastSend+this.minInterval-Date.now();if(wait>0){if(!l.timer){l.timer=setTimeout(()=>{l.timer=null;this.pump(l)},wait);l.timer.unref?.()}return}
  const target=l.want;l.busy=true;l.lastSend=Date.now();this.bump();
  const settle=(ok,detail)=>{l.busy=false;if(this.links.get(l.id)!==l)return;if(l.want!==target){this.bump();this.pump(l);return}
   if(ok){l.done=true;l.error=null;l.attempts=0;this.bump();return}
   l.attempts++;l.error=detail;
   if(l.attempts<this.retries){l.timer=setTimeout(()=>{l.timer=null;this.pump(l)},this.backoff*2**(l.attempts-1));l.timer.unref?.()}
   else{l.done=true;l.error=`did not switch ${target?'on':'off'} after ${this.retries} tries: ${detail}`;this.engine.log(`${this.fixtureName(l.id)}: ${l.error}`)}
   this.bump()};
  Promise.resolve().then(()=>inst.set(l.device,target)).then(r=>{l.via=r?.via??null;settle(r?.on===target,`it reads back ${r?.on===true?'on':r?.on===false?'off':'no state'}`)},err=>settle(false,err?.message??String(err)));
 }
 fixtureName(id){const f=this.idx?.byId.get(id);return f?`${f.name} (${f.id})`:id}
 // Wait until these switch fixtures have finished switching (confirmed, or given up), at most timeout ms.
 async settle(ids,timeout=8000){const end=Date.now()+timeout;while(Date.now()<end&&ids.some(id=>{const l=this.links.get(id);return l&&(!l.done||l.busy)}))await new Promise(r=>setTimeout(r,40));return ids.map(id=>this.report(id))}
 report(id){const l=this.links.get(id),f=this.index().byId.get(id),st=l?this.state(l):null;
  return {id,name:f?.name??id,plugin:f?.device.plugin,device:f?.device.id,on:st?.on??null,online:st?.online??null,...(l&&l.want!==null?{asked:l.want}:{}),confirmed:!!l&&l.want!==null&&l.done&&!l.error&&st?.on===l.want,pending:!!l&&(!l.done||l.busy),...(l?.via?{via:l.via}:{}),...(l?.error?{error:l.error}:st?.error?{error:st.error}:{})}}
 // plugin.switch: send now, armed or not. The host remembers the state as the show's, so a later frame does not undo it.
 switchNow(ids,on){const idx=this.index();for(const id of ids){const f=idx.byId.get(id);let l=this.links.get(id);if(!l){l={id,plugin:f.device.plugin,device:f.device.id,seen:on,want:null,busy:false,done:true,attempts:0,error:null,lastSend:-Infinity,timer:null,via:null};this.links.set(id,l)}l.seen=on;this.drive(l,on)}}
 // plugin.sync: make every switch fixture's device match the show now (armed only).
 syncAll(frames){const idx=this.index(),ids=[];for(const s of frames){const f=idx.byId.get(s.id),l=f&&this.links.get(s.id);if(!l)continue;const want=s.intensity>ON_LEVEL;l.seen=want;this.drive(l,want);ids.push(s.id)}return ids}

 // ── Readback ──
 summary(id){const m=this.catalog().get(id),e=this.loaded.get(id);let status=null;try{status=e?.instance?.status()??null}catch(err){status={error:err.message}}
  const patched=[...this.index().byId.values()].filter(f=>f.device.plugin===id).length;
  return {id,name:m.name,version:m.version,kind:m.kind,description:m.description,builtIn:m.builtIn,enabled:this.enabled(id),running:!!e?.instance,...(e?.error?{error:e.error}:{}),...(m.account?{account:m.account}:{}),...(status?{status}:{}),devices:e?.instance?this.devices(id).size:0,patched};
 }
 list(){const cat=this.catalog();return {plugins:[...cat.keys()].map(id=>this.summary(id)),folder:this.userDir,...(this.problems?.length?{problems:this.problems}:{})}}
 deviceList(plugin){
  const idx=this.index(),linked=new Map([...idx.byId.values()].map(f=>[f.device.plugin+'\n'+f.device.id,f])),groups=this.engine.show.groups;
  const ids=plugin?[plugin]:[...this.loaded.keys()],out=[];
  for(const id of ids){if(plugin)this.instance(id);for(const d of this.devices(id).values()){const f=linked.get(id+'\n'+d.id);out.push({plugin:id,...d,fixture:f?.id??null,...(f?{fixtureName:f.name,groups:groups.filter(g=>g.fixtures.includes(f.id)).map(g=>g.id)}:{})})}}
  // Patched devices the plugin does not list (unplugged, other account, plugin off) still show, as unreachable.
  for(const f of idx.byId.values())if((!plugin||f.device.plugin===plugin)&&!out.some(d=>d.plugin===f.device.plugin&&d.id===f.device.id))out.push({plugin:f.device.plugin,id:f.device.id,name:f.name,online:false,on:null,reach:this.loaded.get(f.device.plugin)?.instance?'not found':'plugin off',fixture:f.id,fixtureName:f.name,groups:groups.filter(g=>g.fixtures.includes(f.id)).map(g=>g.id)});
  return out;
 }
 // runtime.plugins / runtime.switches, rebuilt only when something changed, and absent while no plugin is on and no switch
 // fixture is patched. No timestamps or counters: the desk's stream stays quiet while nothing changes.
 runtime(){
  const idx=this.index();if(!this.loaded.size&&!idx.byId.size)return null;if(this.rt?.version===this.version)return this.rt.value;
  const plugins={};for(const [id,e] of this.loaded){let s=null;try{s=e.instance?.status()}catch{}plugins[id]={name:e.manifest.name,running:!!e.instance,...(e.error?{error:e.error}:{}),...(s?{signedIn:!!s.signedIn,cloud:s.cloud?.state??null,local:s.local?.state??null,...(s.cloud?.error?{cloudError:s.cloud.error}:{})}:{})}}
  const switches={};for(const id of idx.byId.keys()){const r=this.report(id);switches[id]={on:r.on,online:r.online,...(r.pending?{pending:true}:{}),...(r.asked!==undefined&&(r.pending||r.error)?{asked:r.asked}:{}),...(r.error?{error:r.error}:{})}}
  const value={plugins,switches};this.rt={version:this.version,value};return value;
 }
 health(){
  const idx=this.index();if(!idx.byId.size)return [];const out=[],offline=[],off=new Map();
  for(const f of idx.byId.values()){const e=this.loaded.get(f.device.plugin);if(!e?.instance){off.set(f.device.plugin,(off.get(f.device.plugin)??0)+1);continue}
   const l=this.links.get(f.id);if(l?.error&&l.done)out.push({id:'switch',level:'warn',message:`${f.name} (${e.manifest.name}): ${l.error}`});
   else if(this.state({plugin:f.device.plugin,device:f.device.id})?.online===false||!this.devices(f.device.plugin).has(f.device.id))offline.push(f.name)}
  if(offline.length)out.push({id:'switch',level:'warn',message:`${offline.length===1?offline[0]+' is':offline.length+' switches are'} offline${offline.length>1?': '+offline.slice(0,6).join(', ')+(offline.length>6?'…':''):''}. Check that ${offline.length===1?'it is':'they are'} plugged in and on the network.`});
  if(this.armed)for(const [id,n] of off)out.push({id:'plugin',level:'warn',message:`${n} switch${n===1?'':'es'} use the ${this.catalog().get(id)?.name??id} plugin, which is off on this computer: they will not follow the show. Turn it on in ☰ → Plugins.`});
  return out;
 }
 // plugin.patch: add (or update) switch fixtures for devices, optionally into a group. Runs inside engine.update().
 patch(s,{plugin,devices,group,groupName}){
  const known=this.devices(plugin),ids=new Set(s.fixtures.map(f=>f.id)),made=[];let x=-6+0.8*s.fixtures.filter(f=>f.profile===SWITCH).length;
  for(const d of devices){
   const dev=known.get(d.device);if(!dev&&!s.fixtures.some(f=>f.device?.plugin===plugin&&f.device.id===d.device))throw Error(`${plugin} has no device ${d.device}: list them with plugin.devices`);
   let f=s.fixtures.find(f=>f.device?.plugin===plugin&&f.device.id===d.device);
   if(f){if(d.id&&d.id!==f.id)throw Error(`${dev?.name??d.device} is already fixture ${f.id}`);if(d.name)f.name=d.name;if(d.onBlackout)f.device.onBlackout=d.onBlackout;if(d.position)f.position=d.position}
   else{let id=d.id;if(id&&ids.has(id))throw Error(`Fixture ${id} already exists: pick another ID`);if(!id){let n=9001;while(ids.has(String(n)))n++;id=String(n)}ids.add(id);
    f={id,name:(d.name??dev?.name??d.device).slice(0,100),profile:SWITCH,universe:0,address:0,enabled:true,verified:true,position:d.position??[Math.round(x*10)/10,0.3,-5],calibration:{home:[.5,.5],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:false},device:{plugin,id:d.device,...(d.onBlackout?{onBlackout:d.onBlackout}:{})}};
    s.fixtures.push(f);x+=.8}
   made.push(f.id);
  }
  if(group){let g=s.groups.find(x=>x.id===group);
   if(g){if(g.children?.length)throw Error(`${g.name} is a parent group: add the switches to one of its groups`);g.fixtures=[...g.fixtures,...made.filter(id=>!g.fixtures.includes(id))];if(groupName)g.name=groupName}
   else s.groups.push({id:group,name:groupName??group,fixtures:[...made]})}
  return made;
 }
}
