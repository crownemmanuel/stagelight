import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {COMMANDS,SHOW_EDITS} from '../engine/spec.mjs';import {HUMAN_ONLY,assistantTools} from '../engine/assistant.mjs';import {mergeShows} from '../engine/merge.mjs';import {fakeDropbox} from './fixtures/fake-dropbox.mjs';
// Dropbox sync of show files (docs/CLOUD-SYNC.md), against an in-memory stand-in for Dropbox's HTTP API.
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'stagelight-cloud-'));
function mac(box,computer){const root=tmp(),e=new Engine({dataDir:path.join(root,'data'),showsDir:path.join(root,'shows'),output:output()});Object.assign(e.cloud,{fetch:box.fetch,computerName:computer,openUrl:()=>true,redirect:'http://localhost:1460/api/cloud/callback'});return {root,e}}
async function signIn(e,box){await e.command('cloud.configure',{appKey:'abc123key9'});const s=await e.command('cloud.login',{});const {code,state}=box.authorize(s.url);await e.cloud.finishLogin(code,state);return s}
const settle=e=>e.cloud.queue;
const cue=(id,name,duration=5)=>({id,name,duration,loop:false,tracks:[],look:[{id:'401',values:{intensity:1}}]});

test('browser sign-in uses PKCE and a one-time state, and keeps the sign-in out of the show',async()=>{
 const box=fakeDropbox(),{root,e}=mac(box,'Home Mac');
 assert.equal(e.runtime().cloud,undefined,'nothing in the runtime until Dropbox is set up');
 await assert.rejects(e.command('cloud.login',{}),/app key first/);
 await e.command('cloud.configure',{appKey:'abc123key9'});assert.equal(e.runtime().cloud.state,'signed-out');
 let opened=null;e.cloud.openUrl=u=>{opened=u;return true};
 const s=await e.command('cloud.login',{});const u=new URL(s.url);assert.equal(opened,s.url,'opens the browser');
 assert.equal(u.origin+u.pathname,'https://www.dropbox.com/oauth2/authorize');assert.equal(u.searchParams.get('code_challenge_method'),'S256');assert.equal(u.searchParams.get('token_access_type'),'offline');assert.equal(u.searchParams.get('redirect_uri'),'http://localhost:1460/api/cloud/callback');
 assert.equal(new URL(s.pasteUrl).searchParams.get('redirect_uri'),null,'the paste-a-code link has no redirect');
 const {code,state}=box.authorize(s.url);
 await assert.rejects(e.cloud.finishLogin(code,'wrong-state'),/does not match/);
 const r=await e.cloud.finishLogin(code,state);assert.equal(r.account.name,'The Operator');
 const st=await e.command('cloud.status');assert.equal(st.signedIn,true);assert.equal(st.account,'The Operator');assert.equal(st.appKey,'…key9');assert.equal(st.state,'no-file');
 const file=path.join(root,'data','cloud-sync.json');assert.equal(fs.statSync(file).mode&0o777,0o600,'owner-only file');assert.match(fs.readFileSync(file,'utf8'),/refresh-secret-1/);
 assert.ok(!JSON.stringify(e.show).includes('refresh-secret'),'never in the show');assert.ok(!JSON.stringify(st).includes('refresh-secret'));assert.ok(!e.logs.join('\n').includes('refresh-secret'));
 await e.command('cloud.logout');assert.equal(box.revoked,1);assert.equal(e.runtime().cloud.signedIn,false);assert.doesNotMatch(fs.readFileSync(file,'utf8'),/refresh-secret/);
});

test('home saves and uploads; the venue opens it from Dropbox and picks up later changes, never while armed',async()=>{
 const box=fakeDropbox(),home=mac(box,'Home Mac'),venue=mac(box,'Venue Mac');await signIn(home.e,box);await signIn(venue.e,box);
 await home.e.command('cue.save',{cue:cue('verse','Verse')});await home.e.command('show.save',{name:'Sunday'});await settle(home.e);
 assert.ok(box.files.has('sunday.json'),'saving uploads (auto upload is on)');assert.equal(home.e.runtime().cloud.state,'synced');
 const up=JSON.parse(box.files.get('sunday.json').text);assert.equal(up._sync.computer,'Home Mac');assert.equal(up.settings,undefined,'this Mac\'s settings are never uploaded');
 const list=await venue.e.command('cloud.status',{list:true});assert.deepEqual(list.files.map(f=>f.name),['Sunday']);
 venue.e.show.settings.target='10.0.0.1';
 await venue.e.command('cloud.open',{name:'Sunday',discard:true});assert.ok(venue.e.show.cues.some(c=>c.id==='verse'));assert.equal(venue.e.show.settings.target,'10.0.0.1','the venue keeps its own network settings');
 assert.equal(venue.e.runtime().showFile.name,'Sunday');assert.ok(fs.existsSync(path.join(venue.root,'shows','Sunday.json')),'saved into the local shows folder');assert.equal(venue.e.runtime().cloud.state,'synced');
 // Home changes it again.
 await home.e.command('cue.save',{cue:cue('chorus','Chorus')});await home.e.command('show.save',{});await settle(home.e);
 await venue.e.cloud.refresh();const rc=venue.e.runtime().cloud;assert.equal(rc.state,'cloud-changes');assert.equal(rc.newer.computer,'Home Mac');
 venue.e.output.armed=true;await assert.rejects(venue.e.command('cloud.sync'),/Output is armed/);assert.ok(!venue.e.show.cues.some(c=>c.id==='chorus'),'nothing changed while armed');
 await assert.rejects(venue.e.command('cloud.open',{name:'Sunday',discard:true}),/armed|Disarm/);venue.e.output.armed=false;
 const before=venue.e.versions.list().length,r=await venue.e.command('cloud.sync');assert.equal(r.did,'downloaded');assert.ok(venue.e.show.cues.some(c=>c.id==='chorus'));
 assert.ok(venue.e.versions.list().length>before,'a version is kept before taking the other computer\'s show');assert.equal(venue.e.runtime().cloud.state,'synced');assert.equal(venue.e.runtime().showFile.dirty,false);
 assert.equal(venue.e.show.settings.target,'10.0.0.1');
});

test('changes on both computers to different items merge, and both end up with everything',async()=>{
 const box=fakeDropbox(),home=mac(box,'Home Mac'),venue=mac(box,'Venue Mac');await signIn(home.e,box);await signIn(venue.e,box);
 await home.e.command('show.save',{name:'Tour'});await settle(home.e);await venue.e.command('cloud.open',{name:'Tour',discard:true});
 await home.e.command('cue.save',{cue:cue('home-cue','From home')});await home.e.command('show.save',{});await settle(home.e);
 await venue.e.command('cue.save',{cue:cue('venue-cue','From the venue')});await venue.e.command('settings.set',{clearFade:4});await venue.e.command('show.save',{});await settle(venue.e);
 assert.equal(venue.e.runtime().cloud.state,'both-changed','an auto upload never replaces a newer version');assert.ok(!JSON.parse(box.files.get('tour.json').text).cues.some(c=>c.id==='venue-cue'));
 const r=await venue.e.command('cloud.sync');assert.equal(r.did,'merged');assert.ok(r.changes.theirs.some(c=>/From home/.test(c)));assert.ok(r.changes.mine.some(c=>/From the venue/.test(c)));
 for(const id of ['home-cue','venue-cue'])assert.ok(venue.e.show.cues.some(c=>c.id===id),id);
 const cloud=JSON.parse(box.files.get('tour.json').text);assert.ok(cloud.cues.some(c=>c.id==='venue-cue')&&cloud.cues.some(c=>c.id==='home-cue'),'the merge is uploaded');assert.equal(cloud._sync.computer,'Venue Mac');
 const back=await home.e.command('cloud.sync');assert.equal(back.did,'downloaded');assert.ok(home.e.show.cues.some(c=>c.id==='venue-cue'));assert.equal(home.e.show.playback.clearFade,4);
 assert.equal(home.e.runtime().cloud.state,'synced');assert.equal(venue.e.runtime().cloud.state,'synced');
});

test('the same item changed on both is a conflict, settled per item with mine or theirs; refused under the lock',async()=>{
 const box=fakeDropbox(),home=mac(box,'Home Mac'),venue=mac(box,'Venue Mac');await signIn(home.e,box);await signIn(venue.e,box);
 await home.e.command('cue.save',{cue:cue('intro','Intro',5)});await home.e.command('show.save',{name:'Gala'});await settle(home.e);await venue.e.command('cloud.open',{name:'Gala',discard:true});
 await home.e.command('cue.save',{cue:cue('intro','Intro',8)});await home.e.command('show.save',{});await settle(home.e);
 await venue.e.command('cue.save',{cue:cue('intro','Intro',12)});await venue.e.command('cue.save',{cue:cue('outro','Outro')});
 const r=await venue.e.command('cloud.sync');assert.equal(r.did,'conflicts');assert.deepEqual(r.conflicts.map(c=>c.key),['cues/intro'],'a cue changed on both is one choice, never mixed field by field');assert.equal(r.conflicts[0].mine,'duration 12');assert.equal(r.conflicts[0].theirs,'duration 8');assert.match(r.conflicts[0].label,/Cue “Intro”/);
 assert.equal(venue.e.runtime().cloud.state,'conflicts');assert.equal(venue.e.runtime().cloud.conflicts,1);assert.equal(venue.e.show.cues.find(c=>c.id==='intro').duration,12,'nothing replaced until chosen');
 const st=await venue.e.command('cloud.status');assert.equal(st.pending.conflicts.length,1);assert.equal(st.pending.from,'Home Mac');
 await assert.rejects(venue.e.command('cloud.resolve',{choices:{'cues/other':'mine'}}),/Still to choose/);
 await venue.e.command('performance.lock',{enabled:true});await assert.rejects(venue.e.command('cloud.resolve',{all:'theirs'}),/performance lock/);await venue.e.command('performance.lock',{enabled:false});
 const done=await venue.e.command('cloud.resolve',{choices:{'cues/intro':'theirs'}});assert.equal(done.did,'merged');
 assert.equal(venue.e.show.cues.find(c=>c.id==='intro').duration,8,'theirs chosen');assert.ok(venue.e.show.cues.some(c=>c.id==='outro'),'my other change is kept');
 const cloud=JSON.parse(box.files.get('gala.json').text);assert.equal(cloud.cues.find(c=>c.id==='intro').duration,8);assert.ok(cloud.cues.some(c=>c.id==='outro'));assert.equal(venue.e.runtime().cloud.state,'synced');
});

test('uploading still works while armed; a lost race with another upload turns into a merge',async()=>{
 const box=fakeDropbox(),home=mac(box,'Home Mac'),venue=mac(box,'Venue Mac');await signIn(home.e,box);await signIn(venue.e,box);
 await home.e.command('show.save',{name:'Race'});await settle(home.e);await venue.e.command('cloud.open',{name:'Race',discard:true});
 venue.e.output.armed=true;await venue.e.command('cue.save',{cue:cue('live-fix','Live fix')});const up=await venue.e.command('cloud.sync');assert.equal(up.did,'uploaded','only this Mac changed: an upload, fine while armed');venue.e.output.armed=false;
 await home.e.cloud.refresh();await home.e.command('cue.save',{cue:cue('home2','Home 2')});
 // Home believes Dropbox still has its own revision; the strict upload is refused and the show is merged instead.
 home.e.cloud.remote={...home.e.cloud.remote,rev:home.e.cloud.base('Race').rev,show:null};
 const r=await home.e.cloud.run(()=>home.e.cloud.push('Race',home.e.cloud.base('Race').rev));assert.equal(r.did,'merged');
 assert.ok(home.e.show.cues.some(c=>c.id==='live-fix')&&home.e.show.cues.some(c=>c.id==='home2'));
});

test('merge: one-sided edits, deletions, order and this Mac\'s settings',()=>{
 const base={cues:[{id:'a',name:'A'},{id:'b',name:'B'},{id:'c',name:'C'}],settings:{target:'x'}};
 const mine={cues:[{id:'a',name:'A'},{id:'c',name:'C2'},{id:'m',name:'M'}],settings:{target:'mine'}};
 const theirs={cues:[{id:'a',name:'A'},{id:'t',name:'T'},{id:'b',name:'B'},{id:'c',name:'C'}],settings:{target:'theirs'}};
 const r=mergeShows(base,mine,theirs);assert.deepEqual(r.conflicts,[]);assert.deepEqual(r.merged.cues.map(c=>c.id+':'+c.name),['a:A','t:T','c:C2','m:M']);assert.equal(r.merged.settings.target,'mine');
 assert.ok(r.changes.mine.some(c=>/“B”.*removed/.test(c)));
 const d=mergeShows(base,{...mine,cues:[{id:'a',name:'A'}]},{...theirs,cues:[{id:'a',name:'A'},{id:'b',name:'B'},{id:'c',name:'C3'}]});assert.deepEqual(d.conflicts.map(c=>[c.key,c.mine]),[['cues/c','removed']],'deleted here, edited there: asked');
 const f=mergeShows({playback:{a:1,b:1}},{playback:{a:2,b:1}},{playback:{a:3,b:4}});assert.deepEqual(f.conflicts.map(c=>[c.key,c.mine,c.theirs]),[['playback/a','2','3']],'settings blocks still merge field by field');assert.equal(f.merged.playback.b,4);
});

test('cloud commands are MCP tools; sign-in and sync are for people, not the built-in assistant',async()=>{
 for(const k of ['cloud.status','cloud.configure','cloud.login','cloud.logout','cloud.sync','cloud.resolve','cloud.open'])assert.ok(COMMANDS[k],k);
 assert.equal(COMMANDS['cloud.status'].mutates,false);for(const k of ['cloud.open','cloud.resolve'])assert.ok(SHOW_EDITS.has(k),k);
 for(const k of ['cloud.configure','cloud.login','cloud.logout','cloud.sync','cloud.resolve','cloud.open'])assert.ok(HUMAN_ONLY.has(k),k);
 const tools=assistantTools();assert.ok(tools.length<=128);assert.ok(!tools.some(t=>t.key.startsWith('cloud.')));
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await new Promise(r=>setTimeout(r,20));child.kill();
 const list=JSON.parse(out.split('\n')[0]).result.tools,by=n=>list.find(t=>t.name===n);
 assert.equal(by('lights_cloud_status').annotations.readOnlyHint,true);assert.equal(by('lights_cloud_sync').annotations.readOnlyHint,false);assert.ok(by('lights_cloud_resolve').inputSchema.properties.choices);assert.ok(by('lights_cloud_open').inputSchema.required.includes('name'));
});
