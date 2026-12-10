import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import {performance} from 'node:perf_hooks';
import {compose} from '../engine/render.mjs';import {validate,validateShow,COMMANDS} from '../engine/spec.mjs';import {EFFECTS} from '../engine/model.mjs';
// The notes effect (Final Mix, 2026-12-08): a whole MIDI part in one track. No engine, no output.
const show=JSON.parse(fs.readFileSync(new URL('../data/show.json',import.meta.url),'utf8')),fx=['401','402','403','404'];
const cue=(params,extra={})=>({id:'n',name:'n',duration:20,loop:false,look:[],tracks:[{fixtures:fx,effect:'notes',layer:'intensity',start:0,duration:20,fadeIn:0,fadeOut:0,params:{brightness:1,...params},...extra}]});
const lvl=(c,t)=>Object.fromEntries(compose(show,c,t).filter(s=>fx.includes(s.id)).map(s=>[s.id,+s.intensity.toFixed(3)]));
test('notes hit on their exact times, on the chosen fixtures, with attack, hold and decay',()=>{
 assert.equal(EFFECTS.notes.layer,'intensity');
 const c=cue({attack:.1,decay:.4,events:[{t:1,d:.5,i:0},{t:2,is:[1,2],v:.5},{t:3}]});
 assert.deepEqual(lvl(c,.99),{401:0,402:0,403:0,404:0},'nothing before the first note');
 assert.equal(lvl(c,1.05)['401'],.5,'halfway up the attack');assert.equal(lvl(c,1.3)['401'],1,'held');assert.equal(lvl(c,1.7)['401'],.5,'halfway down the decay');assert.equal(lvl(c,1.95)['401'],0);
 assert.deepEqual(lvl(c,2.1),{401:0,402:.5,403:.5,404:0},'is = several fixtures, v = level');
 assert.deepEqual(lvl(c,3.1),{401:1,402:1,403:1,404:1},'no i or is = every fixture');
 // Overlapping hits on one fixture: the loudest wins, never summed past full.
 assert.equal(lvl(cue({events:[{t:1,d:1,i:0,v:.6},{t:1.5,d:1,i:0,v:.9}]}),1.6)['401'],.9);
});
test('one track takes thousands of notes, validates, and stays well inside the frame budget',()=>{
 const events=Array.from({length:4000},(_,k)=>({t:+(k*.004).toFixed(3),d:.02,i:k%4}));const c=cue({decay:.08,events});
 validate(COMMANDS['cue.save'].schema,{cue:c});const s=structuredClone(show);s.cues.push(c);validateShow(s);
 let t0=performance.now();for(let k=0;k<600;k++)compose(show,c,k*.0266);const per=(performance.now()-t0)/600;
 assert.ok(per<4,`compose with 4000 notes took ${per.toFixed(2)} ms a frame`);
});
test('a cue takes up to 256 tracks (was 64)',()=>{
 const tracks=Array.from({length:256},(_,k)=>({fixtures:['401'],effect:'static',layer:'intensity',start:k*.05,duration:.1,params:{brightness:1}}));
 validate(COMMANDS['cue.save'].schema,{cue:{id:'many',name:'many',duration:20,loop:false,tracks}});
 assert.throws(()=>validate(COMMANDS['cue.save'].schema,{cue:{id:'x',name:'x',duration:20,loop:false,tracks:[...tracks,tracks[0]]}}),/invalid array length/);
});
test('an intensity-layer flash on a dark fixture ramps with the track fade (fade-in/out used to be ignored)',()=>{
 const c={id:'f',name:'f',duration:4,loop:false,look:[],tracks:[{fixtures:['401'],effect:'static',layer:'intensity',start:0,duration:2,fadeIn:.5,fadeOut:1,params:{brightness:1,color:'#ffffff'}}]};
 const at=t=>compose(show,c,t).find(s=>s.id==='401').intensity;
 assert.ok(at(.05)<.1,'starts near dark');assert.ok(Math.abs(at(1)-1)<1e-9,'full in the middle');assert.ok(at(1.5)>.2&&at(1.5)<.8,'half way down the fade-out');assert.ok(at(1.99)<.05);
 // A lit fixture is still modulated, not replaced: a static flash leaves its level as it was.
 const lit={...c,look:[{id:'401',values:{intensity:.4}}]};assert.ok(Math.abs(compose(show,lit,1).find(s=>s.id==='401').intensity-.4)<1e-9);
});
