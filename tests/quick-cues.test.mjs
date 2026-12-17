import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';
import {Engine} from '../engine/engine.mjs';import {validateShow,COMMANDS} from '../engine/spec.mjs';import * as APC from '../engine/controllers/apc40mk2.mjs';
import {QUICK_COLORS,quickColor} from '../public/pad-colors.js';import {assistantTools} from '../engine/assistant.mjs';import {describeCommand} from '../engine/takeover.mjs';
// Quick cues (docs/QUICK-CUES.md): a list of their own, toggled from the Simple view's tiles and the APC40 pads.
process.env.LIGHTS_IO_BIN=path.resolve('tests/fixtures/fake-io.mjs');
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false},async check(){return {ok:true,steps:[]}}});
const rig=()=>{let time=0;const e=new Engine({output:output(),clock:()=>time});return {e,at:t=>{time=t;e.tick()},frame:id=>e.frames.find(f=>f.id===id)}};
const look=(id,ids)=>({id,name:id,duration:30,loop:true,tracks:[],look:ids.map(f=>({id:f,values:{intensity:1}}))});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=2000)=>{const t0=Date.now();while(!fn()){if(Date.now()-t0>ms)throw Error('timed out');await wait(10)}};
const setup=async e=>{await e.command('master.set',{value:1});for(const [id,f] of [['fog','301'],['house','401'],['wash','402']])await e.command('cue.save',{cue:look(id,[f])})};
const running=e=>e.running().map(l=>l.cue.id).sort();

test('quick cues save, validate and read back with automatic spread-out colours',async()=>{
 const {e}=rig();await setup(e);
 await e.command('quick.save',{quick:{id:'q-fog',cue:'fog',name:'Fog on',action:'toggle',pad:1}});
 await e.command('quick.save',{quick:{id:'q-house',cue:'house',action:'toggle',pad:2,color:'#ffbd6c'}});
 await assert.rejects(e.command('quick.save',{quick:{id:'q-x',cue:'nope',action:'toggle',pad:3}}),/Unknown cue nope/);
 await assert.rejects(e.command('quick.save',{quick:{id:'q-x',cue:'wash',action:'toggle',pad:1}}),/Pad 1 already holds quick cue Fog on/);
 await assert.rejects(e.command('quick.save',{quick:{id:'q-x',cue:'wash',action:'toggle',pad:41}}),/./);
 const r=await e.command('quick.status');
 assert.deepEqual(r.quick.map(q=>[q.id,q.pad,q.name,q.color,q.ownColor]),[['q-fog',1,'Fog on',QUICK_COLORS[0],false],['q-house',2,'house','#ffbd6c',true]]);
 validateShow(e.show);
 // Spread out: no tile matches the one beside it or above it on the eight-wide grid.
 for(let p=1;p<=40;p++){const c=quickColor({pad:p});if(p%8!==1)assert.notEqual(c,quickColor({pad:p-1}));if(p>8)assert.notEqual(c,quickColor({pad:p-8}))}
 await e.command('quick.delete',{id:'q-house'});assert.deepEqual(e.show.quickCues.map(q=>q.id),['q-fog']);
 await e.command('cue.delete',{id:'fog'});assert.deepEqual(e.show.quickCues,[],'deleting the cue removes its quick cue');
});

test('toggle starts on top of the cue list and releases on the next press; flash only while held',async()=>{
 const {e,at,frame}=rig();await setup(e);
 await e.command('quick.save',{quick:{id:'q-fog',cue:'fog',action:'toggle',pad:1}});await e.command('quick.save',{quick:{id:'q-house',cue:'house',action:'flash',pad:2}});
 await e.command('cue.play',{id:'wash'});at(.1);
 await e.command('quick.trigger',{id:'q-fog',down:true});await e.command('quick.trigger',{id:'q-fog',down:false});at(.2);
 assert.deepEqual(running(e),['fog','wash'],'starts on top, the cue underneath keeps running');assert.equal(frame('301').intensity,1);
 assert.deepEqual(e.runtime().quick,{on:['q-fog'],held:[]});assert.equal(e.runningStatus().find(r=>r.id==='fog').quick,'q-fog');
 await e.command('cue.play',{id:'wash'});at(.3);assert.ok(running(e).includes('fog'),'a newer cue never retires a quick cue');
 await e.command('quick.trigger',{id:'q-fog',down:true});at(.4);assert.deepEqual(running(e),['wash'],'second press releases it');assert.deepEqual(e.runtime().quick.on,[]);
 await e.command('quick.trigger',{id:'q-house',down:true});at(.5);assert.deepEqual(e.runtime().quick,{on:['q-house'],held:['q-house']});assert.equal(frame('401').intensity,1);
 await e.command('quick.trigger',{id:'q-house',down:false});at(.6);assert.deepEqual(e.runtime().quick,{on:[],held:[]});assert.equal(frame('401').intensity,0);
 await e.command('cue.play',{id:'house'});await e.command('quick.trigger',{id:'q-house',down:true});await e.command('quick.trigger',{id:'q-house',down:false});assert.ok(running(e).includes('house'),'a flash never lets go of a cue it did not start');
 await assert.rejects(e.command('quick.trigger',{id:'nope',down:true}),/Unknown quick cue nope/);
});

test('removing a quick cue leaves its running cue as an ordinary cue',async()=>{
 const {e}=rig();await setup(e);await e.command('quick.save',{quick:{id:'q-fog',cue:'fog',action:'toggle',pad:1}});
 await e.command('quick.trigger',{id:'q-fog',down:true});await e.command('quick.delete',{id:'q-fog'});
 assert.deepEqual(running(e),['fog']);assert.equal(e.running()[0].quick,undefined);assert.equal(e.runtime().quick,undefined,'no quick field without quick cues');
});

test('quick cues are commands for MCP, show edits under the lock, OSC triggers, and stay out of the assistant',async()=>{
 for(const k of ['quick.save','quick.delete','quick.trigger','quick.status'])assert.ok(COMMANDS[k],k);
 assert.ok(assistantTools().length<=128);assert.ok(!assistantTools().some(t=>t.key.startsWith('quick.')));
 const {e}=rig();await setup(e);await e.command('quick.save',{quick:{id:'q-fog',cue:'fog',name:'Fog on',action:'toggle',pad:1}});
 await e.command('performance.lock',{enabled:true});await assert.rejects(e.command('quick.save',{quick:{id:'q-2',cue:'wash',action:'toggle',pad:2}}),/performance lock/);
 await e.command('quick.trigger',{id:'q-fog',down:true});assert.deepEqual(running(e),['fog'],'triggering works while locked');
 await e.command('performance.lock',{enabled:false});
 await e.command('trigger.save',{trigger:{id:'fog-on',name:'Fog on',command:'quick.trigger',args:{id:'q-fog',down:true}}});await e.command('trigger.fire',{id:'fog-on'});assert.deepEqual(running(e),[],'a named trigger toggles it');
 assert.equal(describeCommand('quick.trigger',{id:'q-fog'},e.show),'quick cue q-fog');
});

test('APC40 pads fire quick cues in their colours while the show has any, else masters',async()=>{
 const {e}=rig();await setup(e);await e.command('masters.assign',{slot:'m1',cue:'wash',action:'toggle'});
 await e.command('modules.set',{midi:{enabled:true}});await until(()=>e.mods.midi.apc);
 const pad1=[0x90,32,127],up1=[0x80,32,0];
 e.mods.midi.input(pad1);e.mods.midi.input(up1);await e.mods.midi.queue;assert.deepEqual(running(e),['wash'],'no quick cues yet: pad 1 is master 1');
 await e.command('cue.stop',{fade:0});
 await e.command('quick.save',{quick:{id:'q-fog',cue:'fog',action:'toggle',pad:1}});
 assert.equal((await e.command('quick.status')).pads,'quick');
 e.mods.midi.input(pad1);e.mods.midi.input(up1);await e.mods.midi.queue;assert.deepEqual(running(e),['fog'],'pad 1 is now the quick cue');
 const leds=e.mods.midi.wanted();assert.deepEqual(leds.get('pad-1'),[APC.ledMessage('pad-1',APC.nearestColor(QUICK_COLORS[0]),APC.LED.solid)],'lit full in its colour while on');
 assert.deepEqual(leds.get('pad-2'),[[...APC.ledMessage('pad-2',0)]],'a pad with no quick cue is dark');
 e.mods.midi.input(pad1);e.mods.midi.input(up1);await e.mods.midi.queue;assert.deepEqual(e.mods.midi.wanted().get('pad-1'),[APC.ledMessage('pad-1',APC.dimColor(QUICK_COLORS[0]),APC.LED.solid)],'dim when off');
 await e.command('controller.save',{id:'apc40mk2',pads:'masters'});assert.equal(e.mods.midi.profile().pads,'masters');
 e.mods.midi.input(pad1);e.mods.midi.input(up1);await e.mods.midi.queue;assert.deepEqual(running(e),['wash'],'pads: masters puts the masters back');
 await e.mods.close();e.mods=null;
});
