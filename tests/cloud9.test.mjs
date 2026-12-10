import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import {Engine} from '../engine/engine.mjs';import {PROFILE_DEFS} from '../engine/model.mjs';import {encode,baseState,finish} from '../engine/render.mjs';
// Chauvet Cloud 9 low fog, 2Ch (manual Rev. 8): ch1 fan, ch2 fog, 0–10 no function, 11–255 = 1–100 %. Stand-in output, never armed.
const standIn={armed:false,send(){},status(){return {armed:false}},close(){},retarget(){},async check(){return {steps:[]}},async arm(){throw Error('A test must never arm output')}};
const show=JSON.parse(fs.readFileSync(new URL('../data/show.json',import.meta.url),'utf8'));
const cal={home:[.5,.5],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:true};
const unit=(id,address)=>({id,name:'Low fog '+id,profile:'cloud9',universe:5,address,enabled:true,verified:true,position:[0,0.2,3],calibration:cal});
test('Cloud 9 encodes fan and fog per Chauvet’s 2Ch chart, each manual; blackout stops both',()=>{
 assert.equal(PROFILE_DEFS.cloud9.channels,2);assert.ok(PROFILE_DEFS.cloud9.fog);
 const s=structuredClone(show);s.fixtures.push(unit('99',509),unit('100',511));const u=s.settings.mappings[5];
 const bytes=st=>{const p=encode(s,s.fixtures.map(f=>({...baseState(f),...(st[f.id]??{})}))).get(u);return [...p.subarray(508,512)]};
 assert.deepEqual(bytes({}),[0,0,0,0],'off by default');
 assert.deepEqual(bytes({99:{fog:1},100:{fog:.5,fan:.25}}),[255,255,72,133]);
 assert.deepEqual(bytes({99:{fan:1}}),[255,0,0,0],'fan alone runs (manual, e.g. to clear fog)');assert.deepEqual(bytes({99:{fog:1,fan:0}}),[0,255,0,0],'fan can be set to 0 under fog');
 const lit=finish(s,s.fixtures.map(f=>({...baseState(f),...(f.id==='99'?{fan:1}:{})})),1,true);assert.equal(lit.find(f=>f.id==='99').fan,0,'blackout stops the fan');
 // Blackout and master go through fog, so they stop both channels.
 const dark=finish(s,s.fixtures.map(f=>({...baseState(f),...(f.id==='99'?{fog:1}:{})})),1,true);assert.equal(dark.find(f=>f.id==='99').fog,0);
});
test('Cloud 9 can be patched and flashed like the other foggers',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'cloud9-'));fs.writeFileSync(path.join(dir,'show.json'),JSON.stringify(show));const e=new Engine({dataDir:dir,output:standIn});
 await e.command('fixture.patch',{fixture:unit('99',509)});await e.command('fog.flash',{on:true,ids:['99']});
 assert.ok([...(e.fogFlash?.ids??[])].includes('99'),'Flash fog accepts it');await e.command('fog.flash',{on:false});
 await e.close?.();fs.rmSync(dir,{recursive:true,force:true});
});

test('a cue carries a calibrated lead time, published in the OSC catalog',async()=>{
 const {routeOSC}=await import('../engine/osc-routes.mjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lead-'));fs.writeFileSync(path.join(dir,'show.json'),JSON.stringify(show));const e=new Engine({dataDir:dir,output:standIn});
 await e.command('fixture.patch',{fixture:unit('99',509)});
 await e.command('cue.save',{cue:{id:'fog-low',name:'Low cloud',duration:45,loop:false,tracks:[],lead:30,look:[{id:'99',values:{fog:.8,fan:.2}}]}});
 const lib=routeOSC('/stagelight/catalog',[],e.show,{revision:1}).replies.find(([a,args])=>a==='/stagelight/catalog/library'&&args[0]==='fog-low');
 assert.deepEqual([lib[1][0],lib[1][1],lib[1][2].v],['fog-low','Low cloud',30]);
 await e.close?.();fs.rmSync(dir,{recursive:true,force:true});
});
