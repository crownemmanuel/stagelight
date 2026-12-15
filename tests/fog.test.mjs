import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {encode} from '../engine/render.mjs';import {PROFILE_DEFS,ATTRIBUTE_FAMILIES} from '../engine/model.mjs';
// Vertical fog, Hog "Fog Fury Jett 7ch" (Hog DMX output photos 2026-11-29): fog, R, G, B, amber, strobe 0, ch7 held 255.
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const output=()=>({armed:false,send(){},status(){return {armed:false}},async arm(){},close(){}});
const jett=(id,address)=>({id,name:'Fog Fury Jett '+id,profile:'fogjett',universe:4,address,enabled:true,verified:true,position:[-6,0,1],calibration:{home:[.5,.5],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:false}});
async function rig(){let t=0;const e=new Engine({output:output(),clock:()=>t});await e.command('master.set',{value:1});await e.command('fixture.patch',{fixture:jett('2301',279)});
 const bytes=()=>{e.tick();const u=encode(e.show,e.frames,{physical:true}).get(e.show.settings.mappings[4]);return [...u.subarray(278,285)]};return {e,bytes,at:x=>{t=x;e.tick()}}}
test('the profile is the manual\'s 7-channel layout and fog records with intensity',()=>{
 assert.equal(PROFILE_DEFS.fogjett.channels,7);assert.deepEqual(PROFILE_DEFS.fogjett.attributes,['intensity','color','amber','fog']);assert.ok(ATTRIBUTE_FAMILIES.intensity.includes('fog'));
});
test('ch1 is the fog level, independent of the LEDs; RGBA = colour x level, strobe ch6 off, ch7 held 255',async()=>{
 const {e,bytes}=await rig();assert.deepEqual(bytes(),[0,0,0,0,0,0,255],'dark and no fog by default, ch7 255 like the Hog');
 await e.command('fixture.set',{ids:['2301'],values:{fog:.5}});assert.deepEqual(bytes(),[128,0,0,0,0,0,255],'fog with no light');
 await e.command('fixture.set',{ids:['2301'],values:{intensity:.5,color:'#00ff00',amber:1}});assert.deepEqual(bytes(),[128,0,128,0,128,0,255],'level scales the colour, fog unchanged');
 await e.command('blackout.set',{enabled:true});assert.deepEqual(bytes().slice(0,3),[0,0,0],'blackout stops fog and light');await e.command('blackout.set',{enabled:false});assert.equal(bytes()[0],128);
 await e.command('master.set',{value:.5});assert.equal(bytes()[0],64,'the grand master scales fog');await e.command('master.set',{value:0});assert.equal(bytes()[0],0);await e.command('master.set',{value:1});
 await e.command('group.save',{id:'fogs',name:'Fogs',fixtures:['2301']});await e.command('kill.set',{group:'fogs',killed:true});assert.equal(bytes()[0],0,'a kill stops fog');await e.command('kill.set',{group:'fogs',killed:false});
 await e.command('fixture.set',{ids:['2301'],values:{fog:0}});assert.equal(bytes()[0],0);
});
test('Highlight never fires fog; a cue plays its fog level and stopping it stops the fog',async()=>{
 const {e,bytes,at}=await rig();await e.command('fixture.set',{ids:['2301'],values:{fog:1}});await e.command('selection.set',{ids:['2301']});await e.command('highlight.set',{enabled:true});
 const b=bytes();assert.equal(b[1],255,'highlighted at full white');assert.equal(b[0],0,'but no fog');await e.command('highlight.set',{enabled:false});
 await e.command('cue.save',{cue:{id:'fog',name:'Fog',duration:30,loop:true,tracks:[],look:[{id:'2301',values:{intensity:1,fog:.6,color:'#0000ff'}}]}});await e.command('override.release',{fade:0});
 await e.command('cue.play',{id:'fog'});assert.deepEqual(bytes(),[153,0,0,255,0,0,255]);await e.command('cue.stop',{fade:0});at(1);assert.equal(bytes()[0],0,'stopping the cue stops the fog');
 await e.command('cue.play',{id:'fog'});at(2);await e.command('cue.release',{fade:0});at(3);assert.equal(bytes()[0],0,'releasing the last cue (held dark) stops the fog');
});
test('Flash fog: full fog on the foggers, live only, stopped by blackout, off by itself after its time',async()=>{
 const {e,bytes,at}=await rig();const r=await e.command('fog.flash',{on:true,seconds:5});assert.deepEqual(r.created,{on:true,ids:['2301'],seconds:5});
 assert.equal(bytes()[0],255);assert.deepEqual(e.runtime().fogFlash,{ids:['2301'],seconds:5});assert.equal(JSON.stringify(e.show).includes('fogFlash'),false,'never saved');
 await e.command('blackout.set',{enabled:true});assert.equal(bytes()[0],0,'blackout wins');await e.command('blackout.set',{enabled:false});
 at(6);assert.equal(bytes()[0],0,'off after 5 s');assert.equal(e.runtime().fogFlash,undefined);
 await e.command('fog.flash',{on:true});assert.equal(bytes()[0],255);await e.command('fog.flash',{on:false});assert.equal(bytes()[0],0);
 await assert.rejects(e.command('fog.flash',{on:true,ids:['301']}),/No foggers/);
});
test('MCP: lights_fixture_set takes fog and describes it',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await wait(20);child.kill();
 const t=JSON.parse(out.split('\n')[0]).result.tools.find(x=>x.name==='lights_fixture_set');assert.ok(t.inputSchema.properties.values.properties.fog);assert.match(t.description,/vertical foggers/);
});
test('dmx.test sends raw values over everything while armed; dmx.clear and disarm drop them; never saved',async()=>{
 let t=0,sent=null;const out={armed:false,send(p){sent=p},status(){return {armed:this.armed}},async arm(){this.armed=true},close(){this.armed=false}};
 const e=new Engine({output:out,clock:()=>t});await e.command('fixture.patch',{fixture:jett('2301',279)});await e.command('output.arm',{confirmation:'ENABLE_PHYSICAL_OUTPUT'});
 const ch=()=>{e.tick();return [...sent.get(e.show.settings.mappings[4]).subarray(278,285)]};
 await e.command('blackout.set',{enabled:true});await e.command('dmx.test',{id:'2301',channels:{'1':200,'7':255}});assert.deepEqual(ch(),[200,0,0,0,0,0,255],'over blackout');
 await e.command('dmx.test',{id:'2301',channels:{'2':10}});assert.deepEqual(ch().slice(0,2),[200,10],'merged');assert.deepEqual(e.runtime().dmxTest,{'2301':{'1':200,'7':255,'2':10}});
 assert.equal(JSON.stringify(e.show).includes('"dmxTest"'),false,'not in the show');
 await assert.rejects(e.command('dmx.test',{id:'2301',channels:{'8':1}}),/outside/);await assert.rejects(e.command('dmx.test',{id:'2301',channels:{'x':1}}),/outside/);await assert.rejects(e.command('dmx.test',{id:'2301',channels:{'1':256}}),/range/);
 await e.command('dmx.clear',{id:'2301'});assert.equal(ch()[0],0);assert.equal(e.runtime().dmxTest,undefined);
 await e.command('dmx.test',{id:'2301',channels:{'1':255}});await e.command('output.disarm');assert.equal(e.dmxTest.size,0,'disarm clears it');
});

test('a code effect can pulse V-Fog fog: a dark puff, then a lit puff in the effect colour (operator 2026-12-14)',async()=>{
 const {e,bytes,at}=await rig();
 const code='const cycle = 2 * (p.burst + p.gap), k = t % cycle, first = k < p.burst, second = k >= p.burst + p.gap && k < 2 * p.burst + p.gap;\nreturn {fog: first || second ? p.fog : 0, intensity: second ? 1 : 0, color: rgb(p.color)};';
 const params={code,args:{fog:.17,burst:.5,gap:1},color:'#ff0000'};
 const r=await e.command('effect.test',{params,fixtures:['2301']});assert.equal(r.ok,true,r.error);assert.ok(r.sets.includes('fog'));
 await e.command('preset.save',{preset:{id:'fog-pulse',name:'Fog pulse',icon:'haze',effect:'code',layer:'intensity',params}});
 await e.command('fx.apply',{fixtures:['2301'],preset:'fog-pulse'});
 // fx.apply fades the effect in (manual fade), so read the second cycle (3 s long): fog fades in from 0 like intensity.
 at(.2);assert.ok(bytes()[0]>0&&bytes()[0]<43,'fog fades in with the effect');
 at(3.2);let b=bytes();assert.equal(b[0],43,'first puff: fog 17%');assert.equal(b[1],0,'no light');
 at(4);b=bytes();assert.equal(b[0],0,'off between puffs');
 at(4.7);b=bytes();assert.equal(b[0],43,'second puff');assert.deepEqual(b.slice(1,4),[255,0,0],'lit in the effect colour');
 await e.command('blackout.set',{enabled:true});at(4.7);assert.equal(bytes()[0],0,'blackout still zeroes fog');
});
