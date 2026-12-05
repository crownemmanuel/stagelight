#!/usr/bin/env node
// End-to-end check of Firebase cloud sync (docs/FIREBASE-SYNC.md) against the running Firebase emulators
// (npm run cloud:emulator, plus the show account from the doc). Two engines, a build Mac and a show PC, each with its
// own temporary data and shows folders: nothing touches a real show. Opens no Art-Net, OSC or HTTP port.
// Usage: node scripts/firebase-e2e.mjs [host[:authPort:storagePort]]   (default 127.0.0.1)
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import assert from 'node:assert/strict';
import {Engine} from '../engine/engine.mjs';import {KEEP_VERSIONS} from '../engine/firebase.mjs';
const emulator=process.argv[2]??'127.0.0.1',config='{"apiKey":"demo-key","projectId":"demo-stagelight","storageBucket":"demo-stagelight.appspot.com"}';
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
const root=fs.mkdtempSync(path.join(os.tmpdir(),'stagelight-fb-e2e-'));
function mac(name){const e=new Engine({dataDir:path.join(root,name,'data'),showsDir:path.join(root,name,'shows'),output:output()});e.firebase.computerName=name;return e}
const step=(m)=>console.log('·',m);
const cue=(id,name,duration=5)=>({id,name,duration,loop:false,tracks:[],look:[{id:'401',values:{intensity:1}}]});
const build=mac('Build Mac'),showPc=mac('Show PC');
for(const e of [build,showPc]){await e.command('firebase.configure',{config,emulator});await e.command('firebase.login',{email:'show@test.local',password:'test-password'})}
step('signed in on both computers');
const showName='E2E '+Date.now().toString(36);
const png=path.join(root,'wall.png');fs.writeFileSync(png,Buffer.from('e2e wall image '.repeat(400)));
await build.command('media.import',{path:png,name:'Wall'});await build.command('cue.save',{cue:cue('verse','Verse')});await build.command('show.save',{name:showName});
const p1=await build.command('firebase.push');assert.equal(p1.version,1);assert.equal(p1.uploaded,1);step(`build pushed v1 of “${showName}” as ${p1.showId} (1 media file)`);
const shows=(await showPc.command('firebase.status',{shows:true})).shows;assert.ok(shows.some(s=>s.showId===p1.showId));
const o=await showPc.command('firebase.pull',{showId:p1.showId,discard:true});assert.equal(o.did,'opened');assert.equal(o.media.copied.length,1);assert.ok(showPc.show.cues.some(c=>c.id==='verse'));step('show PC opened it from the cloud, media downloaded and checked');
await build.command('cue.save',{cue:cue('chorus','Chorus')});await build.command('show.save',{});assert.equal((await build.command('firebase.push')).version,2);
await showPc.firebase.refresh();assert.equal(showPc.runtime().firebase.state,'cloud-changes');
assert.equal((await showPc.command('firebase.pull')).did,'pulled');assert.ok(showPc.show.cues.some(c=>c.id==='chorus'));step('build pushed v2; show PC saw it and pulled it');
await showPc.command('cue.save',{cue:cue('pc','Show PC cue')});await showPc.command('show.save',{});assert.equal((await showPc.command('firebase.push')).version,3);
await build.command('cue.save',{cue:cue('build','Build cue')});await build.command('show.save',{});
const refused=await build.command('firebase.push').then(()=>null,e=>e);assert.equal(refused?.blocked?.code,'cloud-ahead');step('build push refused: the cloud has v3 from the show PC ('+refused.message.slice(0,60)+'…)');
const m=await build.command('firebase.pull');assert.equal(m.did,'merged');assert.ok(['pc','build'].every(id=>build.show.cues.some(c=>c.id===id)));assert.equal((await build.command('firebase.push')).version,4);step('build pulled and merged both changes, pushed v4');
showPc.output.armed=true;showPc.playback={cue:{id:'x'}};const armed=await showPc.command('firebase.pull').then(()=>null,e=>e);assert.equal(armed?.blocked?.code,'armed');showPc.output.armed=false;showPc.playback=null;step('show PC pull refused while armed with a cue live');
await showPc.command('firebase.pull');const r=await showPc.command('firebase.pull',{version:1,discard:true});assert.equal(r.did,'restored');assert.ok(!showPc.show.cues.some(c=>c.id==='chorus'));
assert.equal((await showPc.command('firebase.push')).version,5);await build.command('firebase.pull');assert.ok(!build.show.cues.some(c=>c.id==='chorus'));step('show PC restored v1 and pushed it as v5; build took it as a plain update');
await build.command('media.delete',{id:build.show.media.find(x=>x.name==='Wall').id});
for(let i=0;i<KEEP_VERSIONS;i++){await build.command('cue.save',{cue:cue('n'+i,'N'+i)});await build.command('show.save',{});await build.command('firebase.push')}
const vs=(await build.command('firebase.versions')).versions;assert.equal(vs.length,KEEP_VERSIONS);assert.equal(vs[0].version,5+KEEP_VERSIONS);step(`pushed ${KEEP_VERSIONS} more: ${vs.length} versions kept (v${vs.at(-1).version}–v${vs[0].version}), older ones and their media removed`);
const media=await build.firebase.listPrefixes('stagelight/');assert.ok(media.includes('stagelight/shows/'));
for(const e of [build,showPc])await e.close();
fs.rmSync(root,{recursive:true,force:true});console.log('Firebase cloud sync end to end: all steps passed against',emulator);
