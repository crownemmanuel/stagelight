import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {encode} from '../engine/render.mjs';import {PROFILE_DEFS} from '../engine/model.mjs';import {outputRGB} from '../public/fixture-colors.js';
// Venue Tetra 12 and Tetra Bar (docs/VENUE-TETRA.md). Charts from Venue's manuals: the same 6-channel block on both,
// R, G, B, amber, master dimmer, strobe. The Tetra Bar's 24ch mode repeats that block per zone, 6 channels apart.
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const output=()=>({armed:false,send(){},status(){return {armed:false}},async arm(){},close(){}});
const fixture=(id,profile,address,x=0)=>({id,name:'Venue '+id,profile,universe:4,address,enabled:true,verified:true,position:[x,4,6],calibration:{home:[.5,.5],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:false}});
async function rig(list){const e=new Engine({output:output(),clock:()=>0});await e.command('master.set',{value:1});for(const f of list)await e.command('fixture.patch',{fixture:f});
 return {e,bytes:(from,n)=>{e.tick();const u=encode(e.show,e.frames,{physical:true}).get(e.show.settings.mappings[4]);return [...u.subarray(from-1,from-1+n)]}}}
const TETRA=['tetra12','tetraBar','tetraBarZone'];
test('the three profiles are the manuals\' 6-channel RGBA block, not moving, with an amber attribute',()=>{
 for(const p of TETRA){const d=PROFILE_DEFS[p];assert.equal(d.channels,6,p);assert.equal(d.moving,false,p);assert.deepEqual(d.attributes,['intensity','color','white','amber'],p);assert.match(d.source,/venuelightingeffects\.com/,p)}
 assert.equal(PROFILE_DEFS.tetraBarZone.zonesPerBar,4);
});
test('Tetra 12 6ch: ch1-4 R G B amber, ch5 master dimmer, ch6 strobe held at 0; dark by default',async()=>{
 const {e,bytes}=await rig([fixture('5001','tetra12',401)]);
 assert.deepEqual(bytes(401,6),[255,255,255,0,0,0],'dark through the dimmer');
 await e.command('fixture.set',{ids:['5001'],values:{intensity:.5,color:'#ff8000',amber:1}});assert.deepEqual(bytes(401,6),[255,128,0,255,128,0]);
 await e.command('fixture.set',{ids:['5001'],values:{amber:0,white:.5}});assert.deepEqual(bytes(401,6),[255,128,0,0,128,0],'its own amber wins over white');
 await e.command('override.release',{fade:0});await e.command('fixture.set',{ids:['5001'],values:{intensity:1,white:.5}});assert.equal(bytes(401,6)[3],128,'with no amber set, white drives the amber LED');
 await e.command('blackout.set',{enabled:true});assert.equal(bytes(401,6)[4],0,'blackout closes the dimmer');
});
test('Tetra Bar 24ch: four zone fixtures 6 apart fill the 24-channel footprint, each zone on its own',async()=>{
 const zones=[0,1,2,3].map(i=>fixture('520'+(i+1),'tetraBarZone',201+6*i,-.375+.25*i));const {e,bytes}=await rig(zones);
 await e.command('fixture.set',{ids:['5201'],values:{intensity:1,color:'#ff0000'}});await e.command('fixture.set',{ids:['5204'],values:{intensity:.5,color:'#0000ff',amber:1}});
 assert.deepEqual(bytes(201,24),[255,0,0,0,255,0, 255,255,255,0,0,0, 255,255,255,0,0,0, 0,0,255,255,128,0]);
 assert.deepEqual(bytes(225,1),[0],'nothing past the 24-channel footprint');
});
test('Tetra Bar 6ch drives the whole bar as one; an unverified fixture sends nothing',async()=>{
 const {e,bytes}=await rig([fixture('5101','tetraBar',301)]);await e.command('fixture.set',{ids:['5101'],values:{intensity:1,color:'#00ff00'}});assert.deepEqual(bytes(301,6),[0,255,0,0,255,0]);
 await e.command('fixture.patch',{fixture:{...fixture('5101','tetraBar',301),verified:false}});assert.deepEqual(bytes(301,6),[0,0,0,0,0,0]);
});
test('preview colour adds amber light; the patch report shows the footprint',async()=>{
 assert.deepEqual(outputRGB('tetra12',[0,0,0],0,{},{amber:1}),[1,.6,0]);assert.deepEqual(outputRGB('tetraBarZone',[0,0,1],.5),[.5,.3,1]);
 const {e}=await rig([fixture('5001','tetra12',401)]);const r=e.patchReport().fixtures.find(f=>f.id==='5001');assert.equal(r.channels,6);assert.equal(r.end,406);assert.match(r.profileName,/Tetra 12/);
});
test('MCP: lights_fixture_patch offers the Venue profiles',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await wait(20);child.kill();
 const t=JSON.parse(out.split('\n')[0]).result.tools.find(x=>x.name==='lights_fixture_patch');const profile=JSON.stringify(t.inputSchema);for(const p of TETRA)assert.ok(profile.includes(`"${p}"`),p);
});
test('a fixture patched after a disarm joins the held look and can be lit',async()=>{
 const {e,bytes}=await rig([]);await e.command('output.disarm',{});await e.command('fixture.patch',{fixture:fixture('5301','tetraBarZone',501)});
 e.tick();assert.ok(e.frames.some(f=>f.id==='5301'),'has a frame while the look is held');
 await e.command('fixture.set',{ids:['5301'],values:{intensity:1,color:'#ffffff',amber:0}});assert.deepEqual(bytes(501,6),[255,255,255,0,255,0]);
 await e.command('fixture.delete',{ids:['5301']});e.tick();assert.ok(!e.frames.some(f=>f.id==='5301'),'a deleted fixture leaves the held look');
});
test('Tetra 3c (as the ETC drove them): red, green, blue scaled by intensity, 3 addresses',async()=>{
 assert.equal(PROFILE_DEFS.tetra3.channels,3);assert.deepEqual(PROFILE_DEFS.tetra3.attributes,['intensity','color']);
 const {e,bytes}=await rig([fixture('5401','tetra3',501),fixture('5402','tetra3',504)]);
 assert.deepEqual(bytes(501,6),[0,0,0,0,0,0],'dark by default: no dimmer channel, so colour is held at 0');
 await e.command('fixture.set',{ids:['5401'],values:{intensity:.5,color:'#0000ff'}});assert.deepEqual(bytes(501,6),[0,0,128,0,0,0]);
});
