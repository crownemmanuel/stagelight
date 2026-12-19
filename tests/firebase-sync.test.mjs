import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Engine} from '../engine/engine.mjs';import {COMMANDS,SHOW_EDITS} from '../engine/spec.mjs';import {HUMAN_ONLY,assistantTools} from '../engine/assistant.mjs';import {REMOTE_REFUSED} from '../engine/remote.mjs';
import {parseFirebaseConfig,parseEmulator,KEEP_VERSIONS} from '../engine/firebase.mjs';import {fakeFirebase} from './fixtures/fake-firebase.mjs';
// Firebase cloud sync (docs/FIREBASE-SYNC.md), against an in-memory stand-in for the Auth and Storage REST APIs.
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'stagelight-firebase-'));
const CONFIG=`const firebaseConfig = {\n  apiKey: "AIzaTestKey1234",\n  authDomain: "demo-stagelight.firebaseapp.com",\n  projectId: "demo-stagelight",\n  storageBucket: "demo-stagelight.firebasestorage.app",\n};`;
function mac(fb,computer){const root=tmp(),e=new Engine({dataDir:path.join(root,'data'),showsDir:path.join(root,'shows'),output:output()});Object.assign(e.firebase,{fetch:fb.fetch,computerName:computer});return {root,e}}
async function signIn(e){await e.command('firebase.configure',{config:CONFIG});return e.command('firebase.login',{email:'show@test.local',password:'test-password'})}
const cue=(id,name,duration=5)=>({id,name,duration,loop:false,tracks:[],look:[{id:'401',values:{intensity:1}}]});
const settle=e=>e.firebase.queue;

test('config parsing, emulator hosts, and the command surface',()=>{
 assert.deepEqual(parseFirebaseConfig(CONFIG),{apiKey:'AIzaTestKey1234',projectId:'demo-stagelight',storageBucket:'demo-stagelight.firebasestorage.app'});
 assert.deepEqual(parseFirebaseConfig('{"apiKey":"k","projectId":"p"}'),{apiKey:'k',projectId:'p',storageBucket:'p.firebasestorage.app'});
 assert.equal(parseFirebaseConfig('nothing here'),null);
 assert.deepEqual(parseEmulator('127.0.0.1'),{host:'127.0.0.1',authPort:9099,storagePort:9199});assert.deepEqual(parseEmulator('localhost:9399:9499'),{host:'localhost',authPort:9399,storagePort:9499});assert.throws(()=>parseEmulator('a b'));
 for(const k of ['firebase.status','firebase.configure','firebase.login','firebase.logout','firebase.push','firebase.pull','firebase.versions'])assert.ok(COMMANDS[k],k);
 assert.ok(SHOW_EDITS.has('firebase.pull'),'pulling changes the show: refused under the performance lock');
 for(const k of ['firebase.configure','firebase.login','firebase.logout','firebase.push','firebase.pull','firebase.versions']){assert.ok(HUMAN_ONLY.has(k),k);assert.ok(REMOTE_REFUSED.has(k),k)}
 const names=assistantTools().map(t=>t.name);assert.ok(!names.some(n=>n.includes('firebase')),'the built-in assistant is not offered cloud sync');assert.ok(names.length<=128);
});

test('sign-in keeps a refresh token, never the password, out of the show',async()=>{
 const fb=fakeFirebase(),{root,e}=mac(fb,'Home Mac');
 assert.equal(e.runtime().firebase,undefined,'nothing in the runtime until keys are saved');
 await assert.rejects(e.command('firebase.login',{email:'show@test.local',password:'x'}),/config first/);
 await assert.rejects(e.command('firebase.configure',{config:'not a config at all'}),/not a Firebase web app config/);
 await e.command('firebase.configure',{config:CONFIG});assert.equal(e.runtime().firebase.state,'signed-out');
 await assert.rejects(e.command('firebase.login',{email:'show@test.local',password:'wrong'}),/wrong email or password/);
 const r=await e.command('firebase.login',{email:'show@test.local',password:'test-password'});assert.equal(r.email,'show@test.local');
 const st=await e.command('firebase.status');assert.equal(st.signedIn,true);assert.equal(st.state,'no-file');assert.equal(st.apiKey,'…1234');assert.equal(st.projectId,'demo-stagelight');
 const file=path.join(root,'data','firebase-sync.json'),saved=fs.readFileSync(file,'utf8');assert.equal(fs.statSync(file).mode&0o777,0o600);
 assert.match(saved,/refresh-secret-1/);assert.doesNotMatch(saved,/test-password/,'the password is never stored');
 for(const where of [JSON.stringify(e.show),JSON.stringify(st),e.logs.map(l=>l.message).join('\n')]){assert.ok(!where.includes('test-password'));assert.ok(!where.includes('refresh-secret'))}
 await e.command('firebase.logout');assert.equal(e.runtime().firebase.signedIn,false);assert.doesNotMatch(fs.readFileSync(file,'utf8'),/refresh-secret/);
 await e.command('firebase.configure',{forget:true});assert.ok(!fs.existsSync(file));assert.equal(e.runtime().firebase,undefined);
});

test('push makes versions under stagelight/, pull opens and follows them on the other computer',async()=>{
 const fb=fakeFirebase(),home=mac(fb,'Home Mac'),venue=mac(fb,'Venue Mac');await signIn(home.e);await signIn(venue.e);
 await assert.rejects(home.e.command('firebase.push'),/Save the show to a file first/);
 await home.e.command('cue.save',{cue:cue('verse','Verse')});await home.e.command('show.save',{name:'Sunday'});
 assert.equal(home.e.runtime().firebase.state,'not-pushed');
 const p=await home.e.command('firebase.push');assert.equal(p.did,'pushed');assert.equal(p.version,1);
 const id=p.showId;assert.match(id,/^sunday-[0-9a-f]{8}$/);
 assert.deepEqual(fb.keys(''),[`stagelight/shows/${id}/latest.json`,`stagelight/shows/${id}/v1/manifest.json`,`stagelight/shows/${id}/v1/show.json`],'everything under the stagelight/ prefix');
 const up=fb.json(`stagelight/shows/${id}/v1/show.json`),head=fb.json(`stagelight/shows/${id}/latest.json`),man=fb.json(`stagelight/shows/${id}/v1/manifest.json`);
 assert.equal(up.settings,undefined,'this Mac\'s settings never go up');assert.ok(up.cues.some(c=>c.id==='verse'));assert.equal(head.version,1);assert.equal(head.from,'Home Mac');assert.equal(man.counts.cues,up.cues.length);
 assert.equal(home.e.runtime().firebase.state,'synced');
 assert.equal((await home.e.command('firebase.push')).did,'nothing','nothing new: no version');
 // The venue has its own network settings and nothing linked yet.
 venue.e.show.settings.target='10.0.0.1';
 const shows=(await venue.e.command('firebase.status',{shows:true})).shows;assert.deepEqual(shows.map(s=>[s.showName,s.version,s.from]),[['Sunday',1,'Home Mac']]);
 const o=await venue.e.command('firebase.pull',{discard:true});assert.equal(o.did,'opened');assert.equal(o.name,'Sunday');
 assert.ok(venue.e.show.cues.some(c=>c.id==='verse'));assert.equal(venue.e.show.settings.target,'10.0.0.1','the venue keeps its own settings');
 assert.equal(venue.e.runtime().showFile.name,'Sunday');assert.ok(fs.existsSync(path.join(venue.root,'shows','Sunday.json')));assert.equal(venue.e.runtime().firebase.state,'synced');
 // Home pushes v2; the venue sees it and pulls it.
 await home.e.command('cue.save',{cue:cue('chorus','Chorus')});await home.e.command('show.save',{});assert.equal(home.e.runtime().firebase.state,'local-changes');
 assert.equal((await home.e.command('firebase.push')).version,2);
 await venue.e.firebase.refresh();const rf=venue.e.runtime().firebase;assert.equal(rf.state,'cloud-changes');assert.deepEqual([rf.newer.version,rf.newer.from],[2,'Home Mac']);
 assert.equal((await venue.e.command('firebase.pull')).did,'pulled');assert.ok(venue.e.show.cues.some(c=>c.id==='chorus'));assert.equal(venue.e.runtime().firebase.state,'synced');
 assert.ok(venue.e.versions.list().some(v=>v.reason==='before-cloud-pull'),'a show version is kept first');
 assert.equal((await venue.e.command('firebase.pull')).did,'nothing');
});

test('push is refused over a cloud version this Mac has not taken in, unless forced',async()=>{
 const fb=fakeFirebase(),home=mac(fb,'Home Mac'),venue=mac(fb,'Venue Mac');await signIn(home.e);await signIn(venue.e);
 await home.e.command('show.save',{name:'Sunday'});await home.e.command('firebase.push');await venue.e.command('firebase.pull',{discard:true});
 await venue.e.command('cue.save',{cue:cue('venue','Venue cue')});await venue.e.command('show.save',{});await venue.e.command('firebase.push');
 await home.e.command('cue.save',{cue:cue('home','Home cue')});await home.e.command('show.save',{});
 const err=await home.e.command('firebase.push').then(()=>null,e=>e);assert.ok(err,'refused');assert.match(err.message,/v2 of “Sunday” from Venue Mac/);assert.deepEqual(err.blocked,{code:'cloud-ahead',override:{force:true}});
 await home.e.firebase.refresh();assert.equal(home.e.runtime().firebase.state,'both-changed');
 const f=await home.e.command('firebase.push',{force:true});assert.equal(f.version,3);assert.equal(fb.json(f.showId&&`stagelight/shows/${f.showId}/v3/manifest.json`).forced,true);
 const vs=(await home.e.command('firebase.versions')).versions;assert.deepEqual(vs.map(v=>[v.version,v.from,v.current]),[[3,'Home Mac',true],[2,'Venue Mac',false],[1,'Home Mac',false]],'the overwritten version stays in the list');
});

test('pull merges changes made on both computers, and stops at conflicts for choices',async()=>{
 const fb=fakeFirebase(),home=mac(fb,'Home Mac'),venue=mac(fb,'Venue Mac');await signIn(home.e);await signIn(venue.e);
 await home.e.command('cue.save',{cue:cue('verse','Verse',5)});await home.e.command('show.save',{name:'Sunday'});await home.e.command('firebase.push');await venue.e.command('firebase.pull',{discard:true});
 // Different cues: merged without asking.
 await venue.e.command('cue.save',{cue:cue('venue','Venue cue')});await venue.e.command('show.save',{});await venue.e.command('firebase.push');
 await home.e.command('cue.save',{cue:cue('home','Home cue')});await home.e.command('show.save',{});
 const m=await home.e.command('firebase.pull');assert.equal(m.did,'merged');assert.ok(['venue','home','verse'].every(id=>home.e.show.cues.some(c=>c.id===id)));
 assert.equal(home.e.runtime().firebase.state,'local-changes','the merge is pushed by the operator');assert.equal((await home.e.command('firebase.push')).version,3);
 // The same cue changed differently: a conflict.
 await venue.e.command('firebase.pull');assert.ok(venue.e.show.cues.some(c=>c.id==='home'));
 await venue.e.command('cue.save',{cue:cue('verse','Verse',8)});await venue.e.command('show.save',{});await venue.e.command('firebase.push');
 await home.e.command('cue.save',{cue:cue('verse','Verse',12)});await home.e.command('show.save',{});
 const c=await home.e.command('firebase.pull');assert.equal(c.did,'conflicts');assert.equal(c.conflicts.length,1);assert.equal(home.e.runtime().firebase.state,'conflicts');
 assert.equal(home.e.show.cues.find(x=>x.id==='verse').duration,12,'nothing changes until choices are made');
 const st=await home.e.command('firebase.status');assert.equal(st.pending.from,'Venue Mac');
 const r=await home.e.command('firebase.pull',{choices:{[c.conflicts[0].key]:'theirs'}});assert.equal(r.did,'merged');assert.equal(home.e.show.cues.find(x=>x.id==='verse').duration,8);
});

test('restore any kept version, then push it as the next one; never over a live show without saying so',async()=>{
 const fb=fakeFirebase(),home=mac(fb,'Home Mac'),venue=mac(fb,'Venue Mac');await signIn(home.e);await signIn(venue.e);
 await home.e.command('show.save',{name:'Sunday'});await home.e.command('firebase.push');
 for(const [i,id] of ['a','b'].entries()){await home.e.command('cue.save',{cue:cue(id,'Cue '+id)});await home.e.command('show.save',{});assert.equal((await home.e.command('firebase.push')).version,i+2)}
 await home.e.command('cue.save',{cue:cue('wip','Work in progress')});
 const un=await home.e.command('firebase.pull',{version:1}).then(()=>null,e=>e);assert.equal(un.blocked.code,'unsaved');
 const r=await home.e.command('firebase.pull',{version:1,discard:true});assert.equal(r.did,'restored');assert.ok(!home.e.show.cues.some(c=>['a','b','wip'].includes(c.id)));
 assert.equal(home.e.runtime().firebase.state,'local-changes','restored here, not yet in the cloud');
 const p=await home.e.command('firebase.push');assert.equal(p.version,4,'pushed as the next version without force');
 await assert.rejects(home.e.command('firebase.pull',{version:9}),/no v9/);
 // The venue takes the restore as a plain update.
 await venue.e.command('firebase.pull',{discard:true});assert.ok(!venue.e.show.cues.some(c=>c.id==='a'));
 // Output armed with a cue live: refused unless confirmed, with the way out named.
 await home.e.command('cue.save',{cue:cue('b2','B2')});await home.e.command('show.save',{});await home.e.command('firebase.push');
 venue.e.output.armed=true;venue.e.playback={cue:{id:'x'}};
 const a=await venue.e.command('firebase.pull').then(()=>null,e=>e);assert.match(a.message,/armed and a cue is live/);assert.deepEqual(a.blocked,{code:'armed',override:{whileArmed:true}});
 assert.ok(!venue.e.show.cues.some(c=>c.id==='b2'),'nothing changed');
 venue.e.playback=null;venue.e.output.armed=false;
 // Pushing is safe at any time, armed included.
 home.e.output.armed=true;await home.e.command('cue.save',{cue:cue('b3','B3')});await home.e.command('show.save',{});assert.equal((await home.e.command('firebase.push')).did,'pushed');
});

test('media goes up once by content, comes down checked, and pruning keeps the newest 30',async()=>{
 const fb=fakeFirebase(),home=mac(fb,'Home Mac'),venue=mac(fb,'Venue Mac');await signIn(home.e);await signIn(venue.e);
 const src=path.join(home.root,'wall.png');fs.writeFileSync(src,Buffer.from('fake png bytes '.repeat(100)));
 await home.e.command('media.import',{path:src,name:'Wall'});await home.e.command('show.save',{name:'Sunday'});
 const p=await home.e.command('firebase.push');assert.equal(p.uploaded,1);const media=fb.keys('stagelight/media/');assert.equal(media.length,1);
 await home.e.command('cue.save',{cue:cue('x','X')});await home.e.command('show.save',{});const p2=await home.e.command('firebase.push');assert.equal(p2.uploaded,0,'the same file is not uploaded again');assert.equal(p2.alreadyThere,1);
 const o=await venue.e.command('firebase.pull',{discard:true});assert.equal(o.media.copied.length,1);
 const m=venue.e.show.media.find(x=>x.name==='Wall');assert.ok(fs.existsSync(path.join(venue.root,'data','media',path.basename(m.src))));
 // A bad copy in the cloud is refused, not written.
 const key=media[0],good=fb.objects.get(key).buf;fb.objects.get(key).buf=Buffer.from('tampered');fs.rmSync(path.join(venue.root,'data','media',path.basename(m.src)));
 await home.e.command('cue.save',{cue:cue('y','Y')});await home.e.command('show.save',{});await home.e.command('firebase.push');
 const bad=await venue.e.command('firebase.pull');assert.equal(bad.media.failed.length,1);assert.match(bad.media.failed[0][1],/hash/);fb.objects.get(key).buf=good;
 // Drop the media and push past KEEP_VERSIONS: old versions and the media only they used are removed.
 await home.e.command('media.delete',{id:home.e.show.media.find(x=>x.name==='Wall').id});
 let last;for(let i=0;i<KEEP_VERSIONS+1;i++){await home.e.command('cue.save',{cue:cue('n'+i,'N'+i)});await home.e.command('show.save',{});last=await home.e.command('firebase.push')}
 const vs=(await home.e.command('firebase.versions')).versions;assert.equal(vs.length,KEEP_VERSIONS);assert.equal(vs[0].version,last.version);assert.equal(vs.at(-1).version,last.version-KEEP_VERSIONS+1);
 assert.deepEqual(fb.keys('stagelight/media/'),[],'media no kept version uses is removed');
 await assert.rejects(home.e.command('firebase.pull',{version:1,discard:true}),/no longer has v1/);
});

test('an expired sign-in asks to sign in again',async()=>{
 const fb=fakeFirebase(),{e}=mac(fb,'Home Mac');await signIn(e);await e.command('show.save',{name:'Sunday'});
 fb.revoke();e.firebase.token=null;await assert.rejects(e.command('firebase.push'),/expired: sign in again/);assert.equal(e.runtime().firebase.state,'signed-out');
});

test('a new bucket in the same project keeps the sign-in; a new project signs out',async()=>{
 const fb=fakeFirebase(),{e}=mac(fb,'Home Mac');await signIn(e);
 await e.command('firebase.configure',{config:CONFIG.replace('demo-stagelight.firebasestorage.app','demo-stagelight-livestage')});
 let st=await e.command('firebase.status');assert.equal(st.storageBucket,'demo-stagelight-livestage');assert.equal(st.signedIn,true,'same project: still signed in');
 await e.command('firebase.configure',{config:CONFIG.replaceAll('demo-stagelight','other-project')});
 st=await e.command('firebase.status');assert.equal(st.signedIn,false,'another project needs its own sign-in');
});

test('Sync from cloud shows the version first (status incoming), and expect refuses a version the operator did not see',async()=>{
 const fb=fakeFirebase(),home=mac(fb,'Home Mac'),venue=mac(fb,'Venue Mac');await signIn(home.e);await signIn(venue.e);
 await home.e.command('cue.save',{cue:cue('verse','Verse')});await home.e.command('show.save',{name:'Sunday'});await home.e.command('firebase.push');
 // Not linked on the venue yet: it would be opened.
 let x=(await venue.e.command('firebase.status',{incoming:true})).incoming;
 assert.equal(x.action,'open');assert.equal(x.version,1);assert.equal(x.showName,'Sunday');assert.equal(x.from,'Home Mac');assert.equal(x.here.linked,false);assert.ok(x.counts.cues>=1);
 const before=JSON.stringify(venue.e.show);assert.equal(JSON.stringify(venue.e.show),before,'looking changes nothing');
 assert.equal((await venue.e.command('firebase.pull',{showId:x.showId,expect:1,discard:true})).did,'opened');
 x=(await venue.e.command('firebase.status',{incoming:true})).incoming;assert.equal(x.action,'nothing');assert.equal(x.here.version,1);
 // Home pushes v2: the venue is shown v2 as a replace.
 await home.e.command('cue.save',{cue:cue('chorus','Chorus')});await home.e.command('show.save',{});await home.e.command('firebase.push');
 x=(await venue.e.command('firebase.status',{incoming:true})).incoming;assert.equal(x.action,'replace');assert.equal(x.version,2);assert.equal(venue.e.runtime().firebase.state,'cloud-changes');
 // Home pushes v3 while the venue operator is looking at v2: taking "v2" is refused and nothing changes.
 await home.e.command('cue.save',{cue:cue('bridge','Bridge')});await home.e.command('show.save',{});await home.e.command('firebase.push');
 await assert.rejects(venue.e.command('firebase.pull',{expect:2}),/moved on to v3/);assert.ok(!venue.e.show.cues.some(c=>c.id==='chorus'));
 assert.equal((await venue.e.command('firebase.pull',{expect:3})).did,'pulled');assert.ok(venue.e.show.cues.some(c=>c.id==='bridge'));
 // Changed on both: shown as a merge with counts.
 await venue.e.command('cue.save',{cue:cue('venue-only','Venue')});await venue.e.command('show.save',{});
 await home.e.command('cue.save',{cue:cue('home-only','Home')});await home.e.command('show.save',{});await home.e.command('firebase.push');
 x=(await venue.e.command('firebase.status',{incoming:true})).incoming;assert.equal(x.action,'merge');assert.ok(x.merge.theirs>=1);assert.ok(x.merge.mine>=1);assert.equal(x.merge.conflicts,0);assert.equal(x.here.changedHere,true);
 await settle(venue.e);home.e.firebase.close();venue.e.firebase.close();
});
