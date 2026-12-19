import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {writeAtomic} from './safety.mjs';
import {showHash} from './show-files.mjs';
import {syncedShow,computerName} from './cloud.mjs';
import {mergeShows} from './merge.mjs';
import {blocked} from './engine.mjs';
// Firebase cloud sync of the show (docs/FIREBASE-SYNC.md), modelled on LiveStage's (livestage/src/core/cloud.ts).
// A push sends the open show file as the next version; another computer pulls (takes in) the latest version, or
// restores any version still kept. Firebase Storage alone holds it all, under a "stagelight/" prefix so one Firebase
// project (and one bucket) can serve LiveStage and StageLight side by side:
//
//   stagelight/shows/<showId>/latest.json         which version is current (written last: the commit point)
//   stagelight/shows/<showId>/v<n>/show.json       the show (without this Mac's settings)
//   stagelight/shows/<showId>/v<n>/manifest.json   who and when, counts, media files with SHA-256
//   stagelight/media/<sha256>                      every media file once, by content
//
// A push is refused when the cloud has a version this computer has not taken in (unless forced), and keeps the newest
// KEEP_VERSIONS versions, removing older ones with the media only they used. Keys, the sign-in token and which local
// show file is linked to which cloud show live in <data>/firebase-sync.json (owner-only): never in the show, its
// versions, exports, the log or the repository. The password is never stored. Nothing here runs per tick: one small
// read of latest.json a minute while signed in and the open show is linked. No npm dependencies: REST over fetch.

export const KEEP_VERSIONS=30;
export const PREFIX='stagelight/';
const FORMAT='stagelight-show-cloud',FORMAT_VERSION=1,POLL_MS=60e3,TIMEOUT=30e3,MEDIA_TIMEOUT=10*60e3,HISTORY=400;
const enc=encodeURIComponent;
const sha256File=async file=>{const h=crypto.createHash('sha256');await pipeline(fs.createReadStream(file),h);return h.digest('hex')};
const newId=name=>(String(name).toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,40)||'show')+'-'+crypto.randomBytes(4).toString('hex');
const ID=/^[a-z0-9][a-z0-9-]{0,60}$/;

// The web app config from the Firebase console, pasted as JSON or as the `const firebaseConfig = {…}` snippet.
export function parseFirebaseConfig(text){
 const pick=k=>String(text).match(new RegExp(`["']?${k}["']?\\s*:\\s*["']([^"']+)["']`))?.[1]?.trim();
 const apiKey=pick('apiKey'),projectId=pick('projectId'),storageBucket=pick('storageBucket')??(projectId?`${projectId}.firebasestorage.app`:undefined);
 return apiKey&&projectId&&storageBucket?{apiKey,projectId,storageBucket}:null;
}
// "127.0.0.1" (default ports 9099 auth, 9199 storage) or "127.0.0.1:9099:9199". Development only.
export function parseEmulator(v){
 if(!v)return null;const [host,a,s]=String(v).trim().split(':');if(!/^[a-z0-9.-]+$/i.test(host))throw Error('Emulator is a host name, optionally with :authPort:storagePort');
 const port=(p,d)=>{const n=p===undefined||p===''?d:Number(p);if(!Number.isInteger(n)||n<1||n>65535)throw Error('Emulator ports are 1–65535');return n};
 return {host,authPort:port(a,9099),storagePort:port(s,9199)};
}

export class FirebaseError extends Error{constructor(message,status=0){super(message);this.status=status}}

export class FirebaseSync{
 constructor({dir,engine,fetch:fetcher=(...a)=>globalThis.fetch(...a),computer=computerName,pollMs=POLL_MS}={}){
  this.dir=dir;this.file=dir?path.join(dir,'firebase-sync.json'):null;this.baseDir=dir?path.join(dir,'firebase-base'):null;this.engine=engine;this.fetch=fetcher;this.computerFn=computer;this.pollMs=pollMs;
  this.config={apiKey:null,projectId:null,storageBucket:null,emulator:null,email:null,uid:null,refreshToken:null,links:{}};
  this.token=null;this.latest=null;this.pending=null;this.error=null;this.busy=false;this.progress=null;this.queue=Promise.resolve();this.localCache={rev:-1,hash:null};
  try{if(this.file&&fs.existsSync(this.file)){const c=JSON.parse(fs.readFileSync(this.file,'utf8'));if(c&&typeof c==='object')this.config={...this.config,...c,links:{...(c.links??{})}}}}catch{engine?.log('Firebase sync settings could not be read; signed out.')}
 }
 get computer(){return this.computerName??=typeof this.computerFn==='function'?this.computerFn():String(this.computerFn)}
 get configured(){return !!(this.config.apiKey&&this.config.projectId&&this.config.storageBucket)}
 get signedIn(){return this.configured&&!!this.config.refreshToken}
 save(){if(!this.file)return;fs.mkdirSync(this.dir,{recursive:true});const tmp=this.file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(this.config,null,1),{mode:0o600});fs.renameSync(tmp,this.file);try{fs.chmodSync(this.file,0o600)}catch{}}
 log(m){this.engine?.log(m)}

 // ── HTTP ──
 endpoints(){
  const c=this.config,e=c.emulator,b=enc(c.storageBucket??'');
  return {signIn:`${e?`http://${e.host}:${e.authPort}/`:'https://'}identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=${enc(c.apiKey??'')}`,
   token:`${e?`http://${e.host}:${e.authPort}/`:'https://'}securetoken.googleapis.com/v1/token?key=${enc(c.apiKey??'')}`,
   storage:`${e?`http://${e.host}:${e.storagePort}`:'https://firebasestorage.googleapis.com'}/v0/b/${b}/o`};
 }
 async http(method,url,{headers={},body,timeout=TIMEOUT,raw=false,what='Firebase'}={}){
  let res;try{res=await this.fetch(url,{method,headers,body,...(body&&typeof body.getReader==='function'?{duplex:'half'}:{}),signal:AbortSignal.timeout?.(timeout)})}
  catch(e){throw new FirebaseError(`${what}: Firebase could not be reached (${e.name==='TimeoutError'?'timed out':e.cause?.code??e.message}). Check this Mac's internet connection.`)}
  if(raw&&res.ok)return res;
  const text=await res.text().catch(()=>'');if(res.ok)return text;
  let msg=text.slice(0,300);try{const j=JSON.parse(text);msg=j.error?.message??j.error_description??msg}catch{}
  if(res.status===404)return null;
  if(res.status===401||res.status===403)throw new FirebaseError(`${what}: not allowed (${msg}). Check that you are signed in with the show's account and that the Storage rules allow it (docs/FIREBASE-SYNC.md).`,res.status);
  throw new FirebaseError(`${what}: HTTP ${res.status} ${msg}`,res.status);
 }
 async idToken(){
  if(this.token&&this.token.refreshToken===this.config.refreshToken&&this.token.exp-60e3>Date.now())return this.token.idToken;
  if(!this.signedIn)throw Error('Not signed in to Firebase: sign in in Settings → Firebase cloud (firebase.login).');
  let t;try{t=await this.http('POST',this.endpoints().token,{headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'refresh_token',refresh_token:this.config.refreshToken}).toString(),what:'Firebase sign-in'})}
  catch(e){if(e.status===400||e.status===401||e.status===403){this.config.refreshToken=null;this.save();this.log('Firebase sign-in expired or was revoked: sign in again.');throw Error('The Firebase sign-in has expired: sign in again (Settings → Firebase cloud).')}throw e}
  if(t===null)throw Error('Firebase sign-in: the token service was not found (check the API key).');
  const j=JSON.parse(t);this.token={idToken:j.id_token,exp:Date.now()+Number(j.expires_in??3600)*1000,refreshToken:this.config.refreshToken};return this.token.idToken;
 }
 async auth(){return {authorization:'Firebase '+await this.idToken()}}
 objectUrl(p){return `${this.endpoints().storage}/${enc(p)}`}
 async getJson(p){const t=await this.http('GET',this.objectUrl(p)+'?alt=media',{headers:await this.auth(),what:`Reading ${p}`});if(t===null)return null;try{return JSON.parse(t)}catch{throw Error(`${p} in the cloud is not readable JSON`)}}
 async putJson(p,value){const r=await this.http('POST',`${this.endpoints().storage}?name=${enc(p)}`,{headers:{...await this.auth(),'content-type':'application/json'},body:JSON.stringify(value),what:`Writing ${p}`});if(r===null)throw Error(`Writing ${p}: the bucket ${this.config.storageBucket} does not exist in project ${this.config.projectId}. Create it in Firebase → Storage, or put the name of a bucket that exists (LiveStage's works) in Change the keys`)}
 async exists(p){return (await this.http('GET',this.objectUrl(p),{headers:await this.auth(),what:`Checking ${p}`}))!==null}
 async remove(p){await this.http('DELETE',this.objectUrl(p),{headers:await this.auth(),what:`Removing ${p}`})}
 async listPrefixes(prefix){
  const out=[];let page='';
  do{const t=await this.http('GET',`${this.endpoints().storage}?prefix=${enc(prefix)}&delimiter=${enc('/')}${page?`&pageToken=${enc(page)}`:''}`,{headers:await this.auth(),what:'Listing the cloud'});if(t===null)break;const j=JSON.parse(t);out.push(...(j.prefixes??[]));page=j.nextPageToken??''}while(page);
  return out;
 }
 // Venue and home connections drop: retry network failures and server errors (not refusals) twice.
 async retry(fn){let last;for(let i=0;i<3;i++){if(i)await new Promise(r=>setTimeout(r,1500*i));try{return await fn()}catch(e){last=e;if(!(e instanceof FirebaseError)||(e.status&&e.status<500))break}}throw last}

 // ── Sign-in (email and password of the show's account; only the refresh token is kept) ──
 async login({email,password}){
  if(!this.configured)throw Error('Paste the Firebase web app config first (Settings → Firebase cloud, or firebase.configure {config}). How: docs/FIREBASE-SYNC.md.');
  const t=await this.http('POST',this.endpoints().signIn,{headers:{'content-type':'application/json'},body:JSON.stringify({email,password,returnSecureToken:true}),what:'Firebase sign-in'}).catch(e=>{if(e.status===400)throw Error('Firebase sign-in failed: wrong email or password, or Email/Password sign-in is not enabled for this project.');throw e});
  if(t===null)throw Error('Firebase sign-in: the sign-in service was not found (check the API key).');
  const j=JSON.parse(t);if(this.config.uid&&this.config.uid!==j.localId){this.config.links={};this.latest=null}
  this.token={idToken:j.idToken,exp:Date.now()+Number(j.expiresIn??3600)*1000,refreshToken:j.refreshToken};
  Object.assign(this.config,{email:j.email??email,uid:j.localId,refreshToken:j.refreshToken});this.error=null;this.save();this.log(`Signed in to Firebase as ${this.config.email}`);this.refreshSoon();
  return {email:this.config.email,uid:this.config.uid};
 }
 logout(){this.config.refreshToken=null;this.token=null;this.latest=null;this.pending=null;this.save();this.log('Signed out of Firebase');return {signedIn:false}}
 configure({config,emulator,forget}){
  if(forget){this.config={apiKey:null,projectId:null,storageBucket:null,emulator:null,email:null,uid:null,refreshToken:null,links:{}};this.token=null;this.latest=null;this.pending=null;if(this.file)fs.rmSync(this.file,{force:true});this.log('Firebase keys forgotten on this Mac');return {configured:false}}
  if(config!==undefined){const c=typeof config==='string'?parseFirebaseConfig(config):config&&typeof config==='object'&&config.apiKey&&config.projectId?{apiKey:config.apiKey,projectId:config.projectId,storageBucket:config.storageBucket??`${config.projectId}.firebasestorage.app`}:null;
   if(!c)throw Error('That is not a Firebase web app config: it needs apiKey, projectId and storageBucket (Project settings → General → Your apps → Config).');
   // A new project or API key is a new sign-in; a new bucket in the same project keeps it (the token is the project's)
   // but starts the file links afresh, since the shows there are other shows.
   const account=c.apiKey!==this.config.apiKey||c.projectId!==this.config.projectId,bucket=c.storageBucket!==this.config.storageBucket;Object.assign(this.config,c);
   if(account){this.config.refreshToken=null;this.config.uid=null;this.config.email=null;this.token=null}
   if(account||bucket){this.config.links={};this.latest=null;this.pending=null}}
  if(emulator!==undefined){const e=parseEmulator(emulator);if(JSON.stringify(e)!==JSON.stringify(this.config.emulator)){this.config.emulator=e;this.config.refreshToken=null;this.token=null;this.latest=null}}
  this.save();this.log('Firebase cloud settings changed');return {configured:this.configured,projectId:this.config.projectId,emulator:this.config.emulator};
 }

 // ── Which cloud show the open file is, and what is newer where ──
 current(){return this.engine.files.current?.name??null}
 link(name=this.current()){return name?this.config.links[name.toLowerCase()]??null:null}
 setLink(name,patch){const k=name.toLowerCase(),l={...(this.config.links[k]??{history:[]}),...patch,name};l.history=[...new Set(l.history)].slice(-HISTORY);
  // A file links to one cloud show: drop any other file pointing at the same show id.
  for(const [key,v] of Object.entries(this.config.links))if(key!==k&&v.showId===l.showId)delete this.config.links[key];
  this.config.links[k]=l;this.save();this.lastSync=new Date().toISOString();this.error=null;return l}
 basePath(id){return path.join(this.baseDir,id+'.json')}
 readBase(id){try{return JSON.parse(fs.readFileSync(this.basePath(id),'utf8'))}catch{return null}}
 writeBase(id,show){if(!this.baseDir)return;fs.mkdirSync(this.baseDir,{recursive:true});writeAtomic(this.basePath(id),JSON.stringify(show))}
 localHash(){const rev=this.engine.revision;if(this.localCache.rev!==rev)this.localCache={rev,hash:showHash(syncedShow(this.engine.show))};return this.localCache.hash}
 state(){
  if(!this.configured)return 'not-set-up';if(!this.signedIn)return 'signed-out';const name=this.current();if(!name)return 'no-file';const l=this.link(name);if(!l)return 'not-pushed';
  if(this.pending?.showId===l.showId&&this.latest?.versionId===this.pending.versionId)return 'conflicts';
  const lt=this.latest?.showId===l.showId?this.latest:null,mine=this.localHash()!==l.baseHash;
  if(!lt||l.history.includes(lt.versionId))return (lt?this.localHash()!==lt.hash:mine)?'local-changes':'synced';
  return mine?'both-changed':'cloud-changes';
 }
 latestPath(id){return `${PREFIX}shows/${id}/latest.json`}
 async readLatest(id){const l=await this.getJson(this.latestPath(id));return l&&l.format===FORMAT?l:null}
 async refresh(){const l=this.link();if(!l||!this.signedIn){this.latest=null;return null}const prev=this.latest;this.latest=await this.readLatest(l.showId);
  if(this.latest&&this.latest.versionId!==prev?.versionId&&!l.history.includes(this.latest.versionId))this.log(`Newer version of “${l.name}” in the cloud: v${this.latest.version} from ${this.latest.from}`);return this.latest}
 refreshSoon(){this.run(()=>this.refresh()).catch(()=>{})}
 // One cloud operation at a time; an error is kept for the desk (runtime.firebase.error) and logged once.
 run(fn){const p=this.queue.then(async()=>{this.busy=true;try{return await fn()}catch(e){if(!e.blocked&&this.error!==e.message){this.error=e.message;if(!/^Not signed in/.test(e.message))this.log('Firebase: '+e.message)}throw e}finally{this.busy=false;this.progress=null}});this.queue=p.catch(()=>{});return p}
 live(){
  if(!this.configured)return undefined;const st=this.state(),l=this.link(),lt=l&&this.latest?.showId===l.showId?this.latest:null;
  return {provider:'firebase',signedIn:this.signedIn,account:this.config.email,file:this.current(),showId:l?.showId??null,state:st,busy:this.busy,progress:this.progress,
   version:l?.version??null,cloudVersion:lt?.version??null,newer:lt&&['cloud-changes','both-changed','conflicts'].includes(st)?{version:lt.version,from:lt.from,createdAt:lt.createdAt}:null,
   conflicts:st==='conflicts'?this.pending.conflicts.length:0,lastSync:l?.at??null,error:this.error,emulator:!!this.config.emulator};
 }
 async status({versions=false,shows=false,incoming=false,showId}={}){
  if(this.signedIn&&this.link())try{await this.run(()=>this.refresh())}catch{}
  const l=this.link();
  return {...(this.live()??{provider:'firebase',signedIn:false,state:'not-set-up'}),computer:this.computer,projectId:this.config.projectId,storageBucket:this.config.storageBucket,
   apiKey:this.config.apiKey?'…'+this.config.apiKey.slice(-4):null,emulator:this.config.emulator,keep:KEEP_VERSIONS,
   link:l?{showId:l.showId,version:l.version,versionId:l.versionId,syncedAt:l.at}:null,latest:this.latest&&l&&this.latest.showId===l.showId?this.latest:null,
   pending:this.state()==='conflicts'?{conflicts:this.pending.conflicts,changes:this.pending.changes,from:this.pending.from,version:this.pending.version}:null,
   ...(versions&&this.signedIn&&l?{versions:await this.run(()=>this.versions(l.showId))}:{}),
   ...(shows&&this.signedIn?{shows:await this.run(()=>this.shows())}:{}),
   ...(incoming&&this.signedIn?await this.run(()=>this.incoming({showId})).then(x=>({incoming:x}),err=>({incoming:null,incomingError:err.message})):{})};
 }
 // What a pull would take in, read-only, so the desk can show it and ask first (docs/FIREBASE-SYNC.md "Sync from cloud").
 // action: open (not linked here: saved into the shows folder and opened) | replace | merge (changed on both) | nothing.
 async incoming({showId}={}){
  const e=this.engine,id=await this.resolveId(showId),latest=await this.readLatest(id);if(!latest)throw Error(`No show ${id} in the cloud`);
  const n=latest.version,manifest=await this.getJson(`${PREFIX}shows/${id}/v${n}/manifest.json`).catch(()=>null);
  const name=this.current(),l=name&&this.link(name)?.showId===id?this.link(name):null,changedHere=!!l&&this.localHash()!==l.baseHash;
  if(l)this.latest=latest;
  const action=!l?'open':l.history.includes(latest.versionId)?'nothing':changedHere?'merge':'replace';
  let merge=null;
  if(action==='merge'){const v=await this.readVersion(id,n);if(v.show){const m=mergeShows(this.readBase(id)??{},syncedShow(e.show),syncedShow(v.show),{});merge={conflicts:m.conflicts.length,theirs:m.changes.theirs.length,mine:m.changes.mine.length}}}
  const files=manifest?.files??[];
  return {showId:id,showName:latest.showName,version:n,from:latest.from,createdAt:latest.createdAt,counts:manifest?.counts??{},media:files.length,megabytes:Math.round(files.reduce((t,f)=>t+(f.size??0),0)/1e5)/10,
   action,merge,here:{file:name??null,linked:!!l,version:l?.version??null,syncedAt:l?.at??null,changedHere,unsaved:e.revision!==e.savedRevision},armed:!!e.output.armed,locked:!!e.locked};
 }

 // ── Listing ──
 async shows(){
  const ids=(await this.listPrefixes(PREFIX+'shows/')).map(p=>p.slice((PREFIX+'shows/').length).replace(/\/$/,'')).filter(id=>ID.test(id));
  const heads=await Promise.all(ids.map(id=>this.readLatest(id).catch(()=>null)));const linked=new Map(Object.values(this.config.links).map(l=>[l.showId,l.name]));
  return heads.filter(Boolean).map(h=>({showId:h.showId,showName:h.showName,version:h.version,createdAt:h.createdAt,from:h.from,linkedTo:linked.get(h.showId)??null})).sort((a,b)=>b.createdAt.localeCompare(a.createdAt));
 }
 async versionNumbers(id){return (await this.listPrefixes(`${PREFIX}shows/${id}/`)).map(p=>Number(p.match(/\/v(\d+)\/$/)?.[1]??NaN)).filter(Number.isInteger).sort((a,b)=>b-a)}
 async versions(id){
  const lt=await this.readLatest(id);if(!lt)return [];
  const nums=(await this.versionNumbers(id)).filter(n=>n<=lt.version),ms=await Promise.all(nums.map(n=>this.getJson(`${PREFIX}shows/${id}/v${n}/manifest.json`).catch(()=>null)));
  const l=Object.values(this.config.links).find(x=>x.showId===id);
  return ms.filter(Boolean).map(m=>({version:m.version,versionId:m.versionId,createdAt:m.createdAt,from:m.from,showName:m.showName,counts:m.counts??{},files:m.files.length,megabytes:Math.round(m.files.reduce((n,f)=>n+f.size,0)/1e5)/10,current:m.version===lt.version,here:l?.versionId===m.versionId}));
 }

 // ── Media: <data>/media/<file>, uploaded once per content ──
 mediaFiles(show){const dir=this.dir?path.join(this.dir,'media'):null,out=[],missing=[];
  for(const m of show.media??[]){const key=path.basename(String(m.src??''));if(!key||!dir)continue;const f=path.join(dir,key);if(fs.existsSync(f))out.push({key,file:f,size:fs.statSync(f).size});else missing.push(key)}
  return {files:[...new Map(out.map(f=>[f.key,f])).values()],missing}}
 async uploadMedia(files,prev){
  const inCloud=new Set(prev?.files?.map(f=>f.sha256)??[]),entries=[];let uploaded=0,bytes=0,done=0;
  for(const f of files){this.progress={phase:'upload',done:done++,total:files.length,key:f.key};const sha=await sha256File(f.file);entries.push({key:f.key,sha256:sha,size:f.size});
   if(inCloud.has(sha)||await this.exists(`${PREFIX}media/${sha}`))continue;
   await this.retry(async()=>{const r=await this.http('POST',`${this.endpoints().storage}?name=${enc(PREFIX+'media/'+sha)}`,{headers:{...await this.auth(),'content-type':'application/octet-stream','content-length':String(f.size)},body:Readable.toWeb(fs.createReadStream(f.file)),timeout:MEDIA_TIMEOUT,what:`Uploading ${f.key}`});if(r===null)throw Error(`Uploading ${f.key}: the bucket ${this.config.storageBucket} does not exist in project ${this.config.projectId}`)});
   inCloud.add(sha);uploaded++;bytes+=f.size}
  return {entries,uploaded,alreadyThere:entries.length-uploaded,megabytesUploaded:Math.round(bytes/1e5)/10};
 }
 // Downloads media the version uses that this Mac does not have (or has different), checking every file's hash.
 async downloadMedia(files){
  const dir=path.join(this.dir,'media'),out={copied:[],skipped:[],failed:[]};let done=0;fs.mkdirSync(dir,{recursive:true});
  for(const f of files){this.progress={phase:'download',done:done++,total:files.length,key:f.key};const key=path.basename(f.key),target=path.join(dir,key);
   try{if(fs.existsSync(target)&&await sha256File(target)===f.sha256){out.skipped.push(key);continue}
    await this.retry(async()=>{const res=await this.http('GET',this.objectUrl(PREFIX+'media/'+f.sha256)+'?alt=media',{headers:await this.auth(),raw:true,timeout:MEDIA_TIMEOUT,what:`Downloading ${key}`});if(res===null)throw Error('not in the cloud');
     const tmp=target+'.download',h=crypto.createHash('sha256');await pipeline(Readable.fromWeb(res.body),async function*(src){for await(const c of src){h.update(c);yield c}},fs.createWriteStream(tmp));
     if(h.digest('hex')!==f.sha256){fs.rmSync(tmp,{force:true});throw Error('the download did not match its hash')}fs.renameSync(tmp,target)});
    out.copied.push(key)}catch(e){out.failed.push([key,e.message])}}
  return out;
 }

 // ── Guard rails for bringing a version in ──
 guard({whileArmed}={},what='take in the cloud version'){
  const e=this.engine,live=!!(e.playback||e.layers?.length||e.scene);
  if(e.output.armed&&!whileArmed)throw blocked('armed',`Output is armed${live?' and a cue is live':''}: ${what} after the show, or turn output off first. Nothing was changed.`,{whileArmed:true});
  if(e.locked)throw blocked('locked',`The performance lock is on: unlock it to ${what}. Nothing was changed.`);
 }
 saveLocal(name){const e=this.engine,saved=e.files.write(name,e.show);e.files.track(saved.name,e.show);e.savedRevision=e.revision;return saved}
 readVersion=async(id,n)=>{const base=`${PREFIX}shows/${id}/v${n}`;const [manifest,show]=await Promise.all([this.getJson(base+'/manifest.json'),this.getJson(base+'/show.json')]);return {manifest,show}};
 checkShow(show,manifest,n){
  if(!manifest||!show)throw Error(`Cloud version v${n} is incomplete`);
  if(manifest.formatVersion>FORMAT_VERSION)throw Error('This cloud version was made by a newer StageLight: update this Mac first.');
  if(!Array.isArray(show.fixtures)||!Array.isArray(show.cues))throw Error(`Cloud version v${n} is not a StageLight show`);
 }
 // Replaces the show with a cloud version (this Mac's settings stay), saves it to its file and links it.
 async take(name,id,{show,manifest},latest,reason,{supersedes=[]}={}){
  const e=this.engine,media=await this.downloadMedia(manifest.files??[]);
  try{e.replaceShow({...syncedShow(show),settings:e.show.settings},reason)}catch(err){throw Error(`That cloud version could not be opened (${err.message}). Nothing was changed.`)}
  this.pending=null;this.saveLocal(name);this.writeBase(id,syncedShow(show));
  const l=this.setLink(name,{showId:id,version:manifest.version,versionId:manifest.versionId,baseHash:showHash(syncedShow(show)),at:new Date().toISOString(),history:[...(this.link(name)?.history??[]),...(manifest.ancestry??[]),manifest.versionId,...supersedes]});
  this.latest=latest;return {media,link:l};
 }

 // ── Push ──
 async push({force=false}={}){
  const name=this.current();if(!name)throw Error('Save the show to a file first (⌘S): the open show file is what is pushed.');
  const e=this.engine,l=this.link(name),id=l?.showId??newId(name),latest=l?await this.readLatest(id):null;this.latest=latest;
  const ahead=!!latest&&!l.history.includes(latest.versionId);
  if(ahead&&!force)throw blocked('cloud-ahead',`The cloud has v${latest.version} of “${name}” from ${latest.from} (${new Date(latest.createdAt).toLocaleString()}) that this Mac has not taken in. Pull it first, or push anyway (it stays in the version list).`,{force:true});
  // What goes up is fixed before the upload starts: an edit made while it travels stays a local change.
  const snap=syncedShow(structuredClone(e.show)),hash=showHash(snap);
  if(latest&&!ahead&&latest.hash===hash){this.saveLocal(name);return {did:'nothing',version:latest.version,state:this.state()}}
  this.saveLocal(name);
  const prev=latest?await this.getJson(`${PREFIX}shows/${id}/v${latest.version}/manifest.json`).catch(()=>null):null;
  const {files,missing}=this.mediaFiles(snap),up=await this.uploadMedia(files,prev);
  const version=(latest?.version??0)+1,versionId=crypto.randomUUID(),createdAt=new Date().toISOString(),ancestry=[...new Set([...(prev?.ancestry??[]),...(latest?[latest.versionId]:[])])].slice(-HISTORY);
  const manifest={format:FORMAT,formatVersion:FORMAT_VERSION,showId:id,showName:name,version,versionId,ancestry,hash,createdAt,from:this.computer,forced:ahead||undefined,
   counts:{fixtures:snap.fixtures?.length??0,cues:snap.cues?.length??0,pages:snap.pages?.length??0,groups:snap.groups?.length??0,scenes:snap.scenes?.length??0,media:snap.media?.length??0},files:up.entries,missing};
  const base=`${PREFIX}shows/${id}/v${version}`;
  await this.retry(()=>this.putJson(base+'/show.json',snap));await this.retry(()=>this.putJson(base+'/manifest.json',manifest));
  // Another computer may have pushed while this one uploaded: never move latest backwards or over theirs.
  const now=await this.readLatest(id);if(now&&now.versionId!==latest?.versionId){this.latest=now;throw Error(`Another computer (${now.from}) pushed v${now.version} meanwhile: pull first, then push again.`)}
  const head={format:FORMAT,formatVersion:FORMAT_VERSION,showId:id,showName:name,version,versionId,hash,createdAt,from:this.computer};
  await this.retry(()=>this.putJson(this.latestPath(id),head));
  this.writeBase(id,snap);this.setLink(name,{showId:id,version,versionId,baseHash:hash,at:createdAt,history:[...(l?.history??[]),...ancestry,versionId]});this.latest=head;this.pending=null;
  let removed={versions:[],media:0},tidyError;try{removed=await this.prune(id)}catch(err){tidyError=err.message}
  this.log(`Pushed “${name}” to the cloud as v${version}${up.uploaded?` (${up.uploaded} media file${up.uploaded===1?'':'s'} uploaded)`:''}${ahead?' over a newer cloud version (forced)':''}`);
  return {did:'pushed',showId:id,version,uploaded:up.uploaded,alreadyThere:up.alreadyThere,megabytesUploaded:up.megabytesUploaded,missing,removed,...(tidyError?{tidyError}:{}),state:this.state()};
 }
 // Keeps the newest `keep` versions; removes older ones with the media no remaining version (of any StageLight show in
 // the bucket) uses. Media goes first and the manifest last, so an interrupted tidy is finished by the next one.
 async prune(id,keep=KEEP_VERSIONS){
  const lt=await this.readLatest(id);if(!lt)return {versions:[],media:0};
  const all=await this.versionNumbers(id),old=all.filter(n=>n<=lt.version).slice(Math.max(1,keep));if(!old.length)return {versions:[],media:0};
  const shas=async(sid,n,must)=>{const m=await this.getJson(`${PREFIX}shows/${sid}/v${n}/manifest.json`);if(!m&&must)throw Error(`Cloud version v${n} has no manifest; older versions were left alone`);return m?.files?.map(f=>f.sha256)??[]};
  const candidates=new Set((await Promise.all(old.map(n=>shas(id,n,false)))).flat()),stay=all.filter(n=>!old.includes(n)).map(n=>shas(id,n,n<=lt.version));
  for(const p of await this.listPrefixes(PREFIX+'shows/')){const other=p.slice((PREFIX+'shows/').length).replace(/\/$/,'');if(other===id)continue;for(const n of await this.versionNumbers(other))stay.push(shas(other,n,false))}
  for(const s of (await Promise.all(stay)).flat())candidates.delete(s);
  for(const s of candidates)await this.remove(`${PREFIX}media/${s}`);
  for(const n of old){await this.remove(`${PREFIX}shows/${id}/v${n}/show.json`);await this.remove(`${PREFIX}shows/${id}/v${n}/manifest.json`)}
  return {versions:old,media:candidates.size};
 }

 // ── Pull (take in the latest version, merging with this Mac's changes) and restore (go back to any kept version) ──
 async resolveId(showId){
  if(showId){if(!ID.test(showId))throw Error('Unknown cloud show id '+showId);return showId}
  const l=this.link();if(l)return l.showId;
  const shows=await this.shows();if(!shows.length)throw Error('There is no StageLight show in the cloud yet: push one first.');
  if(shows.length>1)throw Error(`The cloud has ${shows.length} shows (${shows.map(s=>`${s.showName} [${s.showId}]`).join(', ')}): choose one with showId.`);
  return shows[0].showId;
 }
 async pull({showId,version,expect,choices,all,discard,whileArmed}={}){
  this.guard({whileArmed},version!==undefined?'restore a cloud version':'take in the cloud version');
  const e=this.engine,id=await this.resolveId(showId),latest=await this.readLatest(id);if(!latest)throw Error(`No show ${id} in the cloud`);
  const restore=version!==undefined,n=version??latest.version;
  // expect: the version the operator was shown (firebase.status {incoming}); never take a different one than they agreed to.
  if(!restore&&expect!==undefined&&expect!==latest.version)throw Error(`The cloud moved on to v${latest.version} (from ${latest.from}) since you looked at v${expect}. Sync again to see it. Nothing was changed.`);
  if(!Number.isInteger(n)||n<1||n>latest.version)throw Error(`The cloud has no v${n} of this show (its current version is v${latest.version})`);
  const name=this.current(),linked=name&&this.link(name)?.showId===id?name:null;
  const v=await this.readVersion(id,n);if(restore&&!v.manifest&&!v.show)throw Error(`The cloud no longer has v${n}: it keeps the newest ${KEEP_VERSIONS} versions.`);this.checkShow(v.show,v.manifest,n);
  // Going back to an older version is a decision about the newer ones too: they count as seen, so the restored show
  // can be pushed as the next version without force, and other computers take it as a plain update.
  const supersedes=restore?[latest.versionId,...((await this.getJson(`${PREFIX}shows/${id}/v${latest.version}/manifest.json`).catch(()=>null))?.ancestry??[])]:[];
  if(!linked){
   // A cloud show this file is not linked to: it is saved into the shows folder under its name and opened.
   if(e.revision!==e.savedRevision&&!discard)throw blocked('unsaved',`The current show has unsaved changes${name?' to “'+name+'”':''}. Save it first, or continue without saving (it is kept in show versions).`,{discard:true});
   const target=e.files.name(v.manifest.showName??latest.showName),local=e.files.find(target);
   if(local)try{e.versions.snapshot(e.files.read(local.name).show,'before-cloud-open')}catch{}
   const r=await this.take(local?.name??target,id,v,latest,'before-open',{supersedes});
   this.log(`Opened “${target}” v${n} from the cloud (pushed on ${v.manifest.from})`);return {did:'opened',name:local?.name??target,version:n,media:r.media,state:this.state()};
  }
  const l=this.link(linked),mine=this.localHash()!==l.baseHash;
  if(restore){
   if((mine||e.revision!==e.savedRevision)&&!discard)throw blocked('unsaved',`“${linked}” has changes on this Mac that restoring v${n} would replace. Save or push them first, or continue without them (the show is kept in show versions).`,{discard:true});
   const r=await this.take(linked,id,v,latest,'before-cloud-restore',{supersedes});
   this.log(`Restored “${linked}” to cloud v${n}${n===latest.version?'':` (the cloud is at v${latest.version}: push to make this the next version)`}`);return {did:'restored',version:n,media:r.media,state:this.state()};
  }
  if(l.history.includes(latest.versionId))return {did:'nothing',version:latest.version,state:this.state(),...(mine?{hint:'Nothing newer in the cloud. Push to send this Mac\'s changes.'}:{})};
  if(!mine){const r=await this.take(linked,id,v,latest,'before-cloud-pull');this.log(`Took in v${n} of “${linked}” from ${v.manifest.from}`);return {did:'pulled',version:n,media:r.media,state:this.state()}}
  // Both changed: three-way merge against the version this Mac last synced (engine/merge.mjs).
  const m=mergeShows(this.readBase(id)??{},syncedShow(e.show),syncedShow(v.show),{resolve:choices,all});
  if(m.conflicts.length){this.pending={showId:id,versionId:latest.versionId,version:n,conflicts:m.conflicts,changes:m.changes,from:v.manifest.from};this.latest=latest;
   this.log(`“${linked}” changed here and on ${v.manifest.from}: ${m.conflicts.length} item${m.conflicts.length===1?'':'s'} to choose`);return {did:'conflicts',state:'conflicts',version:n,conflicts:m.conflicts,changes:m.changes}}
  const media=await this.downloadMedia(v.manifest.files??[]);
  try{e.replaceShow({...m.merged,settings:e.show.settings},'before-cloud-merge')}catch(err){throw Error(`The merged show is not valid (${err.message}). Pull again with all: mine or theirs.`)}
  this.pending=null;this.saveLocal(linked);this.writeBase(id,syncedShow(v.show));
  this.setLink(linked,{version:n,versionId:latest.versionId,baseHash:showHash(syncedShow(v.show)),at:new Date().toISOString(),history:[...l.history,...(v.manifest.ancestry??[]),latest.versionId]});this.latest=latest;
  this.log(`Merged v${n} of “${linked}” from ${v.manifest.from}: ${m.changes.theirs.length} change${m.changes.theirs.length===1?'':'s'} from there, ${m.changes.mine.length} from this Mac (push to send the result)`);
  return {did:'merged',version:n,changes:m.changes,media,state:this.state()};
 }
 start(){if(this.timer)return;this.timer=setInterval(()=>{if(this.signedIn&&this.link()&&!this.busy)this.run(()=>this.refresh()).catch(()=>{})},this.pollMs);this.timer.unref?.();if(this.signedIn)this.refreshSoon()}
 close(){clearInterval(this.timer);this.timer=null}
 async command(name,args){
  switch(name){
   case 'firebase.status':return this.status(args);
   case 'firebase.configure':return this.configure(args);
   case 'firebase.login':return this.login(args);
   case 'firebase.logout':return this.logout();
   case 'firebase.push':return this.run(()=>this.push(args));
   case 'firebase.pull':return this.run(()=>this.pull(args));
   case 'firebase.versions':return this.run(async()=>{const id=await this.resolveId(args.showId);return {showId:id,keep:KEEP_VERSIONS,versions:await this.versions(id)}});
  }
  throw Error('Unknown command '+name);
 }
}
