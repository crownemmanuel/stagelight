import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';
import {routeOSC} from '../engine/osc-routes.mjs';
import {encodeOSC,decodePacket} from '../engine/osc.mjs';

async function rig(){
 let now=0,seq=0;
 const e=new Engine({clock:()=>now,output:{armed:false,send(){},status(){return {armed:false,packets:0,interfaces:[]}}}});
 for(const id of ['a','b','c','other'])await e.command('cue.save',{cue:{id,name:id,duration:30,loop:id!=='c',hold:id==='c',tracks:[],look:[{id:id==='other'?'402':'401',values:{intensity:.6}}]}});
 await e.command('page.save',{page:{id:'joy-blue',name:'Joy',cues:['a','b','c'].map((cue,i)=>({id:'jb0'+(i+1),cue,fade:.2,...(i===2?{follow:'manual'}:{follow:'auto',wait:[10.34,9.56][i]})}))}});
 const sends=[];e.fireSends=(p,x)=>sends.push(x.id);
 const sync=(seconds,state=1,extra={})=>e.command('page.timecode',{id:'joy-blue',entry:'jb01',session:'test',seq:++seq,seconds,state,...extra},{origin:{kind:'osc'}});
 return {e,sync,sends,tick:t=>{now=t;e.tick()}};
}
test('media OSC contract and MCP discovery offline',async()=>{
 const {e}=await rig();
 assert.equal(routeOSC('/stagelight/ping',[],e.show,e.runtime()).reply[1][7],'timecode-v1');
 const [m]=decodePacket(encodeOSC('/stagelight/timecode',['Joy','jb01',1.5,1,'ls',7]));
 const r=routeOSC(m.address,m.args,e.show,e.runtime());
 assert.equal(r.command,'page.timecode');assert.equal(r.args.id,'joy-blue');
 assert.equal((await e.command(r.command,r.args)).runtime.timecode.seq,7);
 const p=spawnSync(process.execPath,['mcp/server.mjs'],{input:'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',encoding:'utf8',maxBuffer:4000000});
 assert.ok(JSON.parse(p.stdout).result.tools.some(t=>t.name==='lights_page_timecode'));
});
test('phase, normal follow, pause, stale packet, seeks and held end',async()=>{
 const {e,sync,tick,sends}=await rig();
 await sync(0);const first=e.playback;await sync(.3);assert.equal(first,e.playback);
 tick(10.1);assert.equal(e.playback.entry,'jb02');assert.ok(Math.abs(e.elapsed()-.06)<.001);
 await sync(11,0);tick(50);assert.ok(Math.abs(e.elapsed()-.66)<.001);
 assert.equal((await sync(0,1,{seq:2})).result,'stale');
 await sync(99,0);tick(90);assert.equal(e.playback.entry,'jb03');assert.equal(e.sourceTime(e.playback),29.999999);
 await sync(2);tick(91);assert.equal(e.elapsed(),3);assert.deepEqual(sends,['jb01','jb02']);
 await sync(3,-1);tick(100);assert.equal(e.playback.entry,'jb02');
});
test('manually timed anchor, release only owned runs, stop and takeover',async()=>{
 const {e,sync,tick}=await rig();
 await e.command('cue.play',{id:'other'});await sync(0);await sync(5,0,{entry:'jb03'});tick(8);
 assert.equal(e.elapsed(),5);await sync(0,-2,{entry:'jb03'});assert.equal(e.playback.cue.id,'other');
 await sync(0);await e.command('cue.stop');await sync(4);assert.equal(e.playback,null);
 await e.command('takeover.set',{on:true});await assert.rejects(sync(5),/takeover/i);
});
test('manual GO and stopped zero heartbeat win, ordinary crossing sends once',async()=>{
 const {e,sync,sends}=await rig();
 await sync(0);await sync(10);await sync(10.35);await sync(10.25);await sync(10.36);
 assert.deepEqual(sends,['jb01','jb02']);
 await e.command('page.go',{id:'joy-blue',entry:'jb03'});
 assert.equal((await sync(15)).result,'manual');assert.equal(e.playback.entry,'jb03');
 await sync(0,-1);await sync(0,0);await e.command('cue.stop');await sync(0,0);
 assert.equal(e.playback,null);
});
test('effect phase follows media in both directions and programmer remains on top',async()=>{
 const {e,sync,tick}=await rig();
 await e.command('master.set',{value:1});
 await e.command('cue.save',{cue:{id:'b',name:'B',duration:30,loop:true,tracks:[{fixtures:['401'],layer:'intensity',effect:'code',start:0,duration:30,fadeIn:0,fadeOut:0,params:{code:'return {intensity:t/10}'}}]}});
 const value=()=>e.frames.find(f=>f.id==='401').intensity;
 await sync(15.34,0);tick(8);assert.ok(Math.abs(value()-.5)<.001);
 await sync(11.34,0);assert.ok(Math.abs(value()-.1)<.001);
 await e.command('fixture.set',{ids:['401'],values:{intensity:.8}});
 await sync(1);assert.equal(value(),.8);
});
test('timed anchors seek silently, including an exact playing boundary and initial paused packet',async()=>{
 const {e,sync,sends}=await rig();
 await sync(1.5,0);await sync(3,1,{entry:'jb02'});await sync(0,0,{entry:'jb03'});
 const [packet]=decodePacket(encodeOSC('/stagelight/timecode',['Joy','jb01',0,1,'test',4,1]));
 const route=routeOSC(packet.address,packet.args,e.show,e.runtime());
 assert.equal(route.args.seek,1);await e.command(route.command,route.args);
 assert.deepEqual(sends,[]);assert.equal(e.playback.entry,'jb01');
 await sync(10.2,1,{seq:5});await sync(10.35,1,{seq:6,seek:1});
 assert.deepEqual(sends,[]);assert.equal(e.playback.entry,'jb02');
 await sync(0,1,{seq:7,entry:'jb03'});await sync(0,1,{seq:8,entry:'jb03'});
 assert.deepEqual(sends,['jb03']);
 await assert.rejects(sync(0,1,{seq:9,seek:2}));
});
test('disjoint paused anchor is retired without disturbing an independent cue',async()=>{
 const {e,sync}=await rig();
 await e.command('cue.play',{id:'other'});
 await e.command('cue.save',{cue:{id:'b',name:'Second',duration:30,loop:true,tracks:[],look:[{id:'403',values:{intensity:.5}}]}});
 await sync(0,0);await sync(1,0,{entry:'jb02'});
 assert.deepEqual(e.running().map(r=>r.cue.id),['other','b']);
 await sync(0,1,{entry:'jb03'});assert.deepEqual(e.running().map(r=>r.cue.id),['other','c']);
});
