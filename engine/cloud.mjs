import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {execFileSync,spawn} from 'node:child_process';
import {writeAtomic} from './safety.mjs';
import {showHash} from './show-files.mjs';
import {mergeShows,same} from './merge.mjs';
import {blocked} from './engine.mjs';
// Cloud sync of show files through Dropbox (docs/CLOUD-SYNC.md). The operator signs in once per Mac in the browser
// (OAuth 2 with PKCE: no password and no app secret ever reach StageLight); the refresh token is kept in
// <data>/cloud-sync.json (owner-only), never in the show, its versions, exports or the log. The open show file
// "<name>.json" is kept in step with Dropbox/Apps/<app folder>/<name>.json. Dropbox revisions tell which side changed
// since the last sync; when both did, the shows are merged item by item (engine/merge.mjs) and only real conflicts are
// asked. This Mac's settings (network, adapter) are never uploaded and never taken from the cloud.
// No npm dependencies: Dropbox is called with fetch. Nothing here runs per tick: a poll once a minute while signed in.

// LIGHTS_DROPBOX_BASE points every call at one local stand-in (scripts/fake-dropbox.mjs) for development only.
const FAKE=process.env.LIGHTS_DROPBOX_BASE?.replace(/\/$/,'');
const AUTH=FAKE?FAKE+'/oauth2/authorize':'https://www.dropbox.com/oauth2/authorize',TOKEN=FAKE?FAKE+'/oauth2/token':'https://api.dropboxapi.com/oauth2/token',API=FAKE?FAKE+'/2/':'https://api.dropboxapi.com/2/',CONTENT=FAKE?FAKE+'/2/':'https://content.dropboxapi.com/2/';
const POLL_MS=60e3,LOGIN_TTL=15*60e3,TIMEOUT=30e3;
// Dropbox-API-Arg is an HTTP header: anything outside ASCII must be \u-escaped (show names may be "Nöel").
const headerArg=a=>JSON.stringify(a).replace(/[\u007f-￿]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
const b64url=buf=>buf.toString('base64').replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
// The show as it is compared and synced: without this Mac's settings and without the sync stamp.
export const syncedShow=show=>{const {settings,_sync,...rest}=show??{};return rest};
export const syncHash=show=>showHash(syncedShow(show));
let cachedName;
// This Mac's name as the operator knows it (System Settings → General → About), stamped on every upload so the other
// computer can say who saved it. LIGHTS_COMPUTER_NAME overrides it.
export function computerName(){
 if(process.env.LIGHTS_COMPUTER_NAME)return process.env.LIGHTS_COMPUTER_NAME.slice(0,80);if(cachedName)return cachedName;
 let n='';if(process.platform==='darwin')try{n=execFileSync('scutil',['--get','ComputerName'],{encoding:'utf8',timeout:1500,stdio:['ignore','pipe','ignore']}).trim()}catch{}
 return cachedName=(n||os.hostname().replace(/\.local$/i,'')||'This Mac').slice(0,80);
}
const openBrowser=url=>{if(process.platform!=='darwin')return false;spawn('open',[url],{stdio:'ignore',detached:true}).unref();return true};

export class DropboxError extends Error{constructor(message,{status,summary}={}){super(message);this.status=status;this.summary=summary??''}}

export class CloudSync{
 constructor({dir,engine,fetch:fetcher=(...a)=>globalThis.fetch(...a),open=openBrowser,computer=computerName,pollMs=POLL_MS}={}){
  this.dir=dir;this.file=dir?path.join(dir,'cloud-sync.json'):null;this.baseDir=dir?path.join(dir,'cloud-base'):null;this.engine=engine;this.fetch=fetcher;this.openUrl=open;this.computerFn=computer;this.pollMs=pollMs;
  this.config={appKey:null,refreshToken:null,account:null,autoPush:true,files:{}};this.access=null;this.login=null;this.remote=null;this.pending=null;this.error=null;this.lastSync=null;this.busy=false;this.queue=Promise.resolve();this.redirect=null;this.localCache={rev:-1,hash:null};
  try{if(this.file&&fs.existsSync(this.file)){const c=JSON.parse(fs.readFileSync(this.file,'utf8'));if(c&&typeof c==='object')this.config={...this.config,...c,files:{...(c.files??{})}}}}catch{engine?.log('Dropbox sync settings could not be read; signed out.')}
 }
 get computer(){return this.computerName??=typeof this.computerFn==='function'?this.computerFn():String(this.computerFn)}
 get appKey(){return this.config.appKey||process.env.LIGHTS_DROPBOX_APP_KEY||null}
 get signedIn(){return !!(this.appKey&&this.config.refreshToken)}
 // Owner-only file (0600), written whole then renamed, like assistant.json.
 save(){if(!this.file)return;fs.mkdirSync(this.dir,{recursive:true});const tmp=this.file+'.tmp';fs.writeFileSync(tmp,JSON.stringify(this.config,null,1),{mode:0o600});fs.renameSync(tmp,this.file);try{fs.chmodSync(this.file,0o600)}catch{}}
 log(m){this.engine?.log(m)}

 // ── Dropbox HTTP ──
 async call(url,{body,headers={},auth=true,raw=false}={}){
  const h={...headers};if(auth)h.authorization='Bearer '+await this.token();
  let res;try{res=await this.fetch(url,{method:'POST',headers:h,body,signal:AbortSignal.timeout?.(TIMEOUT)})}catch(e){throw new DropboxError(`Dropbox could not be reached (${e.name==='TimeoutError'?'timed out':e.cause?.code??e.message}). Check this Mac's internet connection.`,{status:0})}
  if(res.ok)return raw?res:res.json();
  const text=await res.text().catch(()=>''),j=(()=>{try{return JSON.parse(text)}catch{return null}})(),summary=j?.error_summary??j?.error_description??j?.error??text.slice(0,200);
  if(res.status===401&&auth){this.access=null;if(/expired_access_token/.test(summary))throw new DropboxError('retry',{status:401,summary})}
  throw new DropboxError(`Dropbox ${res.status===401?'did not accept the sign-in':res.status===429?'is rate limiting: try again in a minute':'returned an error'} (HTTP ${res.status})${summary?': '+String(summary).slice(0,200):''}`,{status:res.status,summary:String(summary)});
 }
 async rpc(endpoint,arg){try{return await this.call(API+endpoint,{body:arg===undefined?'null':JSON.stringify(arg),headers:{'content-type':'application/json'}})}catch(e){if(e.message==='retry')return this.call(API+endpoint,{body:arg===undefined?'null':JSON.stringify(arg),headers:{'content-type':'application/json'}});throw e}}
 async token(){
  if(this.access&&this.access.until>Date.now()+60e3)return this.access.token;
  if(!this.signedIn)throw Error('Not signed in to Dropbox: sign in in Settings → Dropbox sync (cloud.login).');
  try{const t=await this.call(TOKEN,{auth:false,body:new URLSearchParams({grant_type:'refresh_token',refresh_token:this.config.refreshToken,client_id:this.appKey}),headers:{'content-type':'application/x-www-form-urlencoded'}});this.access={token:t.access_token,until:Date.now()+(t.expires_in??14400)*1000};return this.access.token}
  catch(e){if(e.status===400||e.status===401){this.config.refreshToken=null;this.save();this.log('Dropbox sign-in was revoked or expired: sign in again.');throw Error('The Dropbox sign-in has expired or was revoked: sign in again (Settings → Dropbox sync).')}throw e}
 }
 pathOf(name){return '/'+name+'.json'}
 async meta(name){try{const m=await this.rpc('files/get_metadata',{path:this.pathOf(name)});return m['.tag']==='file'?{rev:m.rev,modified:m.server_modified,bytes:m.size}:null}catch(e){if(/not_found/.test(e.summary))return null;throw e}}
 async list(){const out=[];let r=await this.rpc('files/list_folder',{path:'',limit:2000});for(;;){for(const m of r.entries)if(m['.tag']==='file'&&/\.json$/i.test(m.name)&&!m.name.startsWith('.'))out.push({name:m.name.slice(0,-5),rev:m.rev,modified:m.server_modified,bytes:m.size});if(!r.has_more)break;r=await this.rpc('files/list_folder/continue',{cursor:r.cursor})}return out.sort((a,b)=>b.modified.localeCompare(a.modified))}
 async download(name){
  const go=()=>this.call(CONTENT+'files/download',{headers:{'dropbox-api-arg':headerArg({path:this.pathOf(name)})},raw:true});let res;try{res=await go()}catch(e){if(e.message!=='retry')throw e;res=await go()}
  const meta=JSON.parse(res.headers.get('dropbox-api-result')??'{}'),text=await res.text();let show;try{show=JSON.parse(text)}catch{throw Error(`“${name}” in Dropbox is not a readable show file`)}
  if(!show||!Array.isArray(show.fixtures)||!Array.isArray(show.cues))throw Error(`“${name}” in Dropbox is not a StageLight show`);
  const stamp=show._sync&&typeof show._sync==='object'?show._sync:{};return {name,rev:meta.rev,modified:meta.server_modified,show:syncedShow(show),computer:typeof stamp.computer==='string'?stamp.computer.slice(0,80):null,savedAt:typeof stamp.savedAt==='string'?stamp.savedAt:null,revision:Number.isInteger(stamp.revision)?stamp.revision:null};
 }
 // strict update: refused (conflict) when the file in Dropbox is no longer the revision this upload was based on.
 async upload(name,show,rev,revision){
  const body=JSON.stringify({...syncedShow(show),_sync:{computer:this.computer,savedAt:new Date().toISOString(),revision}},null,1);
  const arg={path:this.pathOf(name),mode:rev?{'.tag':'update',update:rev}:{'.tag':'add'},autorename:false,mute:true,strict_conflict:true};
  const go=()=>this.call(CONTENT+'files/upload',{body,headers:{'dropbox-api-arg':headerArg(arg),'content-type':'application/octet-stream'}});
  try{let m;try{m=await go()}catch(e){if(e.message!=='retry')throw e;m=await go()}return {rev:m.rev,modified:m.server_modified}}
  catch(e){if(e.status===409&&/conflict/.test(e.summary))return {conflict:true};throw e}
 }

 // ── Sign-in (OAuth 2 code flow with PKCE, docs/CLOUD-SYNC.md) ──
 startLogin({open=true}={}){
  if(!this.appKey)throw Error('Add the Dropbox app key first (Settings → Dropbox sync, or cloud.configure {appKey}). How to get one: docs/CLOUD-SYNC.md.');
  const verifier=b64url(crypto.randomBytes(48)),state=b64url(crypto.randomBytes(18)),challenge=b64url(crypto.createHash('sha256').update(verifier).digest());
  this.login={verifier,state,at:Date.now(),redirect:this.redirect};
  const q=extra=>AUTH+'?'+new URLSearchParams({client_id:this.appKey,response_type:'code',code_challenge:challenge,code_challenge_method:'S256',token_access_type:'offline',...extra});
  const url=this.redirect?q({state,redirect_uri:this.redirect}):q({}),pasteUrl=q({});
  const opened=open?!!this.openUrl(url):false;this.log('Dropbox sign-in started in the browser');
  return {url,pasteUrl,redirect:this.redirect,opened};
 }
 // state is given by the browser redirect; a code pasted by hand (no redirect) has none.
 async finishLogin(code,state){
  const l=this.login;if(!l||Date.now()-l.at>LOGIN_TTL)throw Error('No Dropbox sign-in is waiting (or it is older than 15 minutes): press Sign in again.');
  if(state!==undefined&&state!==l.state)throw Error('This sign-in link does not match the one StageLight started: press Sign in again.');
  const body=new URLSearchParams({code:String(code).trim(),grant_type:'authorization_code',client_id:this.appKey,code_verifier:l.verifier,...(state!==undefined&&l.redirect?{redirect_uri:l.redirect}:{})});
  const t=await this.call(TOKEN,{auth:false,body,headers:{'content-type':'application/x-www-form-urlencoded'}});
  if(!t.refresh_token)throw Error('Dropbox did not give a long-lived sign-in (no refresh token).');
  this.login=null;this.config.refreshToken=t.refresh_token;this.access={token:t.access_token,until:Date.now()+(t.expires_in??14400)*1000};
  let account={id:t.account_id??null,name:null,email:null};try{const a=await this.rpc('users/get_current_account');account={id:a.account_id,name:a.name?.display_name??null,email:a.email??null}}catch{}
  // A different Dropbox account has different files: forget what was synced with the last one.
  if(this.config.account?.id&&this.config.account.id!==account.id){this.config.files={};this.remote=null}
  this.config.account=account;this.error=null;this.save();this.log(`Signed in to Dropbox${account.name?' as '+account.name:''}`);this.refreshSoon();return {account};
 }
 async logout(){
  if(this.config.refreshToken)try{await this.rpc('auth/token/revoke')}catch{}
  this.config.refreshToken=null;this.config.account=null;this.access=null;this.remote=null;this.pending=null;this.save();this.log('Signed out of Dropbox');return {signedIn:false};
 }

 // ── What is newer where ──
 base(name){return name?this.config.files[name.toLowerCase()]??null:null}
 readBase(name){try{return JSON.parse(fs.readFileSync(path.join(this.baseDir,encodeURIComponent(name.toLowerCase())+'.json'),'utf8'))}catch{return null}}
 setBase(name,show,rev,extra={}){
  const s=syncedShow(show);this.config.files[name.toLowerCase()]={name,rev,hash:showHash(s),at:new Date().toISOString(),revision:extra.revision??((this.base(name)?.revision??0)+1),computer:extra.computer??this.computer};
  if(this.baseDir){fs.mkdirSync(this.baseDir,{recursive:true});writeAtomic(path.join(this.baseDir,encodeURIComponent(name.toLowerCase())+'.json'),JSON.stringify(s))}
  this.save();this.lastSync=new Date().toISOString();this.error=null;
 }
 current(){return this.engine.files.current?.name??null}
 // Hashing the show is done once per show revision, never per tick.
 localChanged(name){const b=this.base(name);if(!b)return true;const rev=this.engine.revision;if(this.localCache.rev!==rev||this.localCache.name!==name){this.localCache={rev,name,hash:syncHash(this.engine.show)}}return this.localCache.hash!==b.hash}
 state(){
  if(!this.appKey)return 'not-set-up';if(!this.signedIn)return 'signed-out';const name=this.current();if(!name)return 'no-file';
  // A waiting merge counts only while Dropbox still has the version it was made against.
  if(this.pending?.name===name&&(!this.remote||this.remote.rev===this.pending.rev))return 'conflicts';const b=this.base(name),r=this.remote?.name===name?this.remote:null,mine=this.localChanged(name);
  if(!r)return b?(mine?'local-changes':'synced'):'not-uploaded';
  if(!r.exists)return 'not-uploaded';
  if(!b)return 'both-changed';
  if(r.rev===b.rev)return mine?'local-changes':'synced';
  return mine?'both-changed':'cloud-changes';
 }
 // Asks Dropbox about the open show's file. A new revision is downloaded once (to learn who saved it and to have it
 // ready); the same revision again costs one small metadata call.
 async refresh(){
  const name=this.current();if(!name||!this.signedIn){this.remote=null;return null}
  const m=await this.meta(name);if(!m){this.remote={name,exists:false};return this.remote}
  if(this.remote?.name===name&&this.remote.rev===m.rev)return this.remote;
  const b=this.base(name);
  if(b?.rev===m.rev){this.remote={name,exists:true,rev:m.rev,modified:m.modified,computer:b.computer,savedAt:b.at,show:null};return this.remote}
  const d=await this.download(name);this.remote={name,exists:true,rev:d.rev,modified:d.modified,computer:d.computer,savedAt:d.savedAt,revision:d.revision,show:d.show};
  if(this.state()==='cloud-changes'||this.state()==='both-changed')this.log(`Newer version of “${name}” in Dropbox${d.computer?' from '+d.computer:''}`);
  return this.remote;
 }
 refreshSoon(){this.run(()=>this.refresh()).catch(()=>{})}
 // One Dropbox operation at a time; an error is kept for the desk (runtime.cloud.error), and logged once.
 run(fn){const p=this.queue.then(async()=>{this.busy=true;try{return await fn()}catch(e){if(this.error!==e.message){this.error=e.message;if(!/^Not signed in/.test(e.message))this.log('Dropbox: '+e.message)}throw e}finally{this.busy=false}});this.queue=p.catch(()=>{});return p}
 live(){
  if(!this.appKey&&!this.config.refreshToken)return undefined;const name=this.current(),r=this.remote?.name===name&&this.remote?.exists?this.remote:null;
  return {provider:'dropbox',signedIn:this.signedIn,account:this.config.account?.name??null,file:name,state:this.state(),busy:this.busy,autoPush:this.config.autoPush!==false,
   newer:r&&['cloud-changes','both-changed','conflicts'].includes(this.state())?{computer:r.computer??null,savedAt:r.savedAt??null,modified:r.modified??null}:null,
   conflicts:this.state()==='conflicts'?this.pending.conflicts.length:0,lastSync:this.base(name)?.at??null,error:this.error};
 }
 async status({list=false}={}){
  if(this.signedIn&&this.current())try{await this.run(()=>this.refresh())}catch{}
  const name=this.current(),b=this.base(name),r=this.remote?.name===name?this.remote:null;
  return {...this.live()??{provider:'dropbox',signedIn:false,state:this.state()},computer:this.computer,appKey:this.appKey?'…'+this.appKey.slice(-4):null,appKeyFromEnv:!this.config.appKey&&!!process.env.LIGHTS_DROPBOX_APP_KEY,
   redirect:this.redirect,email:this.config.account?.email??null,
   base:b?{rev:b.rev,syncedAt:b.at,revision:b.revision,computer:b.computer}:null,remote:r?(r.exists?{rev:r.rev,modified:r.modified,computer:r.computer,savedAt:r.savedAt,revision:r.revision??null}:{exists:false}):null,
   pending:this.state()==='conflicts'?{conflicts:this.pending.conflicts,changes:this.pending.changes,from:this.pending.computer}:null,
   ...(list&&this.signedIn?{files:await this.run(()=>this.list())}:{})};
 }

 // ── Sync ──
 guard(what){
  if(this.engine.output.armed)throw blocked('armed',`Output is armed: ${what} after the show (turn output off first). Nothing was changed; your show stays as it is.`);
  if(this.engine.locked)throw blocked('locked',`The performance lock is on: unlock it to ${what}. Nothing was changed.`);
 }
 // Writes the show to its local file so the Mac's own copy matches what is in Dropbox.
 saveLocal(name){const e=this.engine,saved=e.files.write(name,e.show);e.files.track(saved.name,e.show);e.savedRevision=e.revision;return saved}
 async push(name,rev){
  // What goes up is fixed before the upload starts: an edit made while it travels stays a local change.
  const b=this.base(name),snap=structuredClone(this.engine.show);this.saveLocal(name);const up=await this.upload(name,snap,rev??null,(Math.max(b?.revision??0,this.remote?.revision??0))+1);
  if(up.conflict){this.remote=null;await this.refresh();return this.mergeNow(name,{})}
  this.pending=null;this.setBase(name,snap,up.rev);this.remote={name,exists:true,rev:up.rev,modified:up.modified,computer:this.computer,savedAt:this.base(name).at,show:null};
  this.log(`Uploaded “${name}” to Dropbox`);return {did:'uploaded',state:this.state()};
 }
 async apply(name,show,rev,reason,{upload,changes,remote}){
  this.guard('bring in the Dropbox changes');const e=this.engine;
  try{e.replaceShow(show,reason)}catch(err){throw Error(`The merged show is not valid (${err.message}). Choose mine or theirs for everything (cloud.resolve {all}).`)}
  this.pending=null;this.saveLocal(name);
  if(upload){const snap=structuredClone(e.show),up=await this.upload(name,snap,rev,(remote?.revision??this.base(name)?.revision??0)+1);if(up.conflict){this.remote=null;await this.refresh();return this.mergeNow(name,{})}this.setBase(name,snap,up.rev);this.remote={name,exists:true,rev:up.rev,modified:up.modified,computer:this.computer,show:null}}
  else this.setBase(name,e.show,rev,{revision:remote?.revision??undefined,computer:remote?.computer??undefined});
  return {did:upload?'merged':'downloaded',state:this.state(),changes};
 }
 async mergeNow(name,{resolve,all}){
  const r=this.remote;if(!r?.exists)return this.push(name,null);
  const theirs=r.show??(await this.download(name)).show,base=this.base(name)?this.readBase(name)??{}:{};
  const m=mergeShows(base,syncedShow(this.engine.show),theirs,{resolve,all});
  if(m.conflicts.length){this.pending={name,rev:r.rev,conflicts:m.conflicts,changes:m.changes,computer:r.computer??null};this.log(`“${name}” changed here and in Dropbox${r.computer?' (from '+r.computer+')':''}: ${m.conflicts.length} item${m.conflicts.length===1?'':'s'} to choose`);return {did:'conflicts',state:'conflicts',conflicts:m.conflicts,changes:m.changes}}
  // Nothing of mine to add: a plain download. Otherwise the merge goes up as the new version.
  const mineAdds=m.changes.mine.length>0||(!this.base(name)&&!same(m.merged,theirs));
  this.log(`Merging “${name}” with Dropbox: ${m.changes.theirs.length} change${m.changes.theirs.length===1?'':'s'} from ${r.computer??'the other computer'}, ${m.changes.mine.length} from this Mac`);
  return this.apply(name,{...m.merged,settings:this.engine.show.settings},r.rev,mineAdds?'before-merge':'before-sync',{upload:mineAdds,changes:m.changes,remote:r});
 }
 async sync(){
  const name=this.current();if(!name)throw Error('Save the show to a file first (Save show as…): files are synced by name.');
  await this.refresh();const st=this.state();
  if(st==='synced')return {did:'nothing',state:st};
  if(st==='local-changes'||st==='not-uploaded')return this.push(name,this.remote?.exists?this.remote.rev:null);
  this.guard('bring in the Dropbox changes');
  // Changes only in Dropbox merge to exactly theirs (nothing of mine differs from the last sync): a plain download.
  return this.mergeNow(name,{});
 }
 async resolve({choices={},all}){
  const name=this.current();if(!this.pending||this.pending.name!==name)throw Error('No merge is waiting: run cloud.sync first.');this.guard('finish the merge');
  this.remote=null;await this.refresh();
  const r=await this.mergeNow(name,{resolve:choices,all});
  if(r.did==='conflicts')throw Error(`Still to choose: ${r.conflicts.map(c=>c.label).slice(0,8).join('; ')}. Give mine or theirs for each key, or all.`);
  return r;
 }
 async openRemote({name,discard}){
  this.guard('open a show from Dropbox');const e=this.engine;
  if(e.revision!==e.savedRevision&&!discard)throw blocked('unsaved',`The current show has unsaved changes${e.files.current?' to “'+e.files.current.name+'”':''}. Save it first, or pass discard:true (it is kept in show versions).`,{discard:true});
  const d=await this.download(name),local=e.files.find(d.name);
  if(local)try{e.versions.snapshot(e.files.read(local.name).show,'before-cloud-open')}catch{}
  e.replaceShow({...d.show,settings:e.show.settings},'before-open');this.saveLocal(local?.name??d.name);this.setBase(local?.name??d.name,e.show,d.rev,{revision:d.revision??undefined,computer:d.computer??undefined});
  this.remote={name:local?.name??d.name,exists:true,rev:d.rev,modified:d.modified,computer:d.computer,savedAt:d.savedAt,show:null};this.pending=null;
  this.log(`Opened “${d.name}” from Dropbox${d.computer?' (saved on '+d.computer+')':''}`);return {did:'opened',name:d.name,state:this.state()};
 }
 // After a save or autosave: upload straight away when nothing newer is in Dropbox (auto upload, on by default).
 saved(){if(!this.signedIn||this.config.autoPush===false||!this.current())return;this.run(async()=>{await this.refresh();const st=this.state();if(st==='local-changes'||st==='not-uploaded')return this.push(this.current(),this.remote?.exists?this.remote.rev:null)}).catch(()=>{})}
 start(){if(this.timer)return;this.timer=setInterval(()=>{if(this.signedIn&&this.current()&&!this.busy)this.run(()=>this.refresh()).catch(()=>{})},this.pollMs);this.timer.unref?.();if(this.signedIn)this.refreshSoon()}
 close(){clearInterval(this.timer);this.timer=null}
 async command(name,args){
  switch(name){
   case 'cloud.status':return this.status(args);
   case 'cloud.configure':{
    if(args.appKey!==undefined){const k=String(args.appKey).trim();if(k!==this.config.appKey){this.config.appKey=k||null;this.config.refreshToken=null;this.config.account=null;this.access=null}}
    if(args.autoPush!==undefined)this.config.autoPush=args.autoPush;this.save();this.log('Dropbox sync settings changed');return {configured:this.live()??{signedIn:false}}}
   case 'cloud.login':return args.code?this.finishLogin(args.code):this.startLogin({open:args.open!==false});
   case 'cloud.logout':return this.logout();
   case 'cloud.sync':return this.run(()=>this.sync());
   case 'cloud.resolve':if(!args.all&&!Object.keys(args.choices??{}).length)throw Error('Give choices {key: mine|theirs} or all: mine|theirs');return this.run(()=>this.resolve(args));
   case 'cloud.open':return this.run(()=>this.openRemote(args));
  }
  throw Error('Unknown command '+name);
 }
}
