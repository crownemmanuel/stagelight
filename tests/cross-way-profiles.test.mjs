import test from 'node:test';import assert from 'node:assert/strict';
import {Engine,MOVING} from '../engine/engine.mjs';import {encode} from '../engine/render.mjs';import {PROFILE_DEFS} from '../engine/model.mjs';
// Cross Way church fixture profiles (docs/CROSS-WAY-PROFILES.md), brought into the main release so its show opens here.
const output=()=>({armed:false,send(){},status(){return {armed:false}},async arm(){},close(){}});
const fixture=(id,profile,address,verified=true)=>({id,name:'CW '+id,profile,universe:4,address,enabled:true,verified,position:[0,4,6],calibration:{home:[.5,.5],panRange:[0,1],tiltRange:[0,1],invertPan:false,invertTilt:false,reviewed:false}});
async function rig(list){const e=new Engine({output:output(),clock:()=>0});await e.command('master.set',{value:1});for(const f of list)await e.command('fixture.patch',{fixture:f});
 return {e,bytes:(from,n)=>{e.tick();const u=encode(e.show,e.frames,{physical:true}).get(e.show.settings.mappings[4]);return u?[...u.subarray(from-1,from-1+n)]:Array(n).fill(0)}}}
test('all six profiles exist; the JCYW is a moving head',()=>{
 for(const p of ['megahex6','megahex11','tetrabar12','alsbar9','megapar3','jcyw11'])assert.ok(PROFILE_DEFS[p],p);
 assert.equal(PROFILE_DEFS.megahex6.channels,6);assert.equal(PROFILE_DEFS.megahex11.channels,11);assert.equal(PROFILE_DEFS.jcyw11.moving,true);assert.ok(MOVING.includes('jcyw11'));
});
test('Mega HEX Par 6ch scales colour by intensity; 11ch uses its dimmer and strobe-open',async()=>{
 const {e,bytes}=await rig([fixture('6001','megahex6',401),fixture('6002','megahex11',411)]);
 await e.command('fixture.set',{ids:['6001','6002'],values:{intensity:.5,color:'#ff00ff',white:1}});
 assert.deepEqual(bytes(401,6),[128,0,128,128,0,0]);
 assert.deepEqual(bytes(411,11),[255,0,255,255,0,0,128,255,0,0,0]);
});
test('the four unconfirmed layouts never send DMX, even if marked verified',async()=>{
 const {e,bytes}=await rig([fixture('6101','tetrabar12',401),fixture('6102','alsbar9',420),fixture('6103','megapar3',440),fixture('6104','jcyw11',450)]);
 await e.command('fixture.set',{ids:['6101','6102','6103','6104'],values:{intensity:1,color:'#ffffff'}});
 assert.ok(bytes(401,60).every(b=>b===0));
});
