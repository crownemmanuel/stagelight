import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';
// Mark (Hog "move in dark", docs/CUE-PLAYBACK.md): fixtures the next marked entry uses preset its colour, position and beam
// while dark during the cue before, and a GO into a marked entry fades only their intensity.
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
const rig=()=>{let time=0;const e=new Engine({output:output(),clock:()=>time});return {e,at:t=>{time=t;e.tick()},frame:id=>e.frames.find(f=>f.id===id),now:()=>time}};
const before={id:'before',name:'Morning',duration:30,loop:true,tracks:[],look:[{id:'401',values:{intensity:1,color:'#ff7800'}}]};
const hill={id:'hill',name:'Hill',duration:30,loop:true,tracks:[],look:[{id:'301',values:{intensity:1,color:'#00ff40',pan:.2,tilt:.7,gobo:3}},{id:'401',values:{intensity:1,color:'#ffb84a'}}]};
const sweep={id:'sweep',name:'Rogue sweep',duration:30,loop:true,look:[],tracks:[{group:'rogues',effect:'chase',start:0,duration:30,params:{color:'#ffffff',brightness:1,speed:.2},fadeIn:0,fadeOut:0}]};
async function setup({mark=true,first=before}={}){
 const r=rig();await r.e.command('master.set',{value:1});for(const cue of [before,hill,sweep])await r.e.command('cue.save',{cue});
 await r.e.command('page.save',{page:{id:'pro',name:'Prologue',cues:[{id:'e1',cue:first.id,fade:0,follow:'manual'},{id:'e2',cue:'hill',fade:4,follow:'manual'}]}});
 if(mark)await r.e.command('page.mark',{id:'pro',entries:['e2'],mark:true});return r;
}
test('dark fixtures the next marked entry uses move to its colour, position and beam after 0.5 s, still at zero',async()=>{
 const {e,at,frame}=await setup();await e.command('page.go',{id:'pro'});at(.1);
 const start=frame('301');assert.equal(start.intensity,0);at(.4);assert.equal(frame('301').pan,start.pan,'not before 0.5 s of dark');
 at(1);const f=frame('301');assert.equal(f.intensity,0,'stays dark');assert.equal(f.pan,.2);assert.equal(f.tilt,.7);assert.equal(f.gobo,3);assert.deepEqual(f.color.map(v=>Math.round(v*255)),[0,255,64]);
 assert.equal(frame('401').color[1]<.6,true,'a lit fixture keeps the look it shows');
 assert.deepEqual(e.runtime().stack.next,{entry:'e2',cue:'hill',mark:true,marked:1});
 assert.notEqual(e.programmed.find(s=>s.id==='301').pan,.2,'the programmer view (recording, release fades) never sees the mark');
});
test('a GO into a marked entry fades only intensity on fixtures that were dark; unmarked crossfades everything',async()=>{
 for(const mark of [true,false]){const {e,at,frame}=await setup({mark});await e.command('page.go',{id:'pro'});at(1);
  await e.command('page.go',{id:'pro'});at(1.4);const f=frame('301');assert.ok(f.intensity>0&&f.intensity<.2,'fading up');
  if(mark){assert.equal(f.pan,.2);assert.equal(f.gobo,3)}else{assert.notEqual(f.pan,.2,'unmarked: pan is mid-crossfade');assert.notEqual(f.gobo,3,'unmarked: the old gobo shows until halfway')}
  const backlight=frame('401');assert.ok(backlight.color[1]>.47&&backlight.color[1]<.72,'a fixture lit in both cues still crossfades its colour');}
});
test('track-driven, programmer and highlighted fixtures are never moved in dark; mark:false clears',async()=>{
 const {e,at,frame}=await setup({first:sweep});await e.command('page.go',{id:'pro'});at(.1);
 for(const t of [.5,1,1.5,2,3])at(t),assert.notEqual(frame('301').gobo,3,'a chase step at zero is not dark');
 await e.command('cue.stop',{fade:0});await e.command('page.save',{page:{id:'pro',name:'Prologue',cues:[{id:'e1',cue:'before',fade:0,follow:'manual'},{id:'e2',cue:'hill',fade:4,follow:'manual',mark:true}]}});await e.command('page.go',{id:'pro',entry:'e1'});
 await e.command('fixture.set',{ids:['301'],values:{pan:.9}});at(4);at(5);assert.equal(frame('301').pan,.9,'the programmer wins');
 await e.command('override.release',{fade:0});at(5.1);at(6);assert.equal(frame('301').pan,.2);
 await e.command('selection.set',{ids:['301']});await e.command('highlight.set',{enabled:true});at(6.1);assert.notEqual(frame('301').pan,.2,'Highlight shows the real look');
 await e.command('highlight.set',{enabled:false});await e.command('page.mark',{id:'pro',mark:false});at(7);at(8);
 assert.notEqual(frame('301').pan,.2);assert.equal(e.show.pages.find(p=>p.id==='pro').cues.some(x=>x.mark),false);assert.equal(e.runtime().stack.next.mark,undefined);
 await assert.rejects(e.command('page.mark',{id:'pro',entries:['nope'],mark:true}),/Unknown cue list entry/);
 await assert.rejects(e.command('page.mark',{id:'nope',mark:true}),/Unknown page/);
});
test('page.mark without entries marks the whole page and is saved in the show',async()=>{
 const {e}=await setup({mark:false});const r=await e.command('page.mark',{id:'pro',mark:true});
 assert.deepEqual(r.created,{marked:2,mark:true});assert.deepEqual(e.show.pages.find(p=>p.id==='pro').cues.map(x=>x.mark),[true,true]);
});
test('MCP: lights_page_mark is listed with its schema',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await wait(20);child.kill();
 const t=JSON.parse(out.split('\n')[0]).result.tools.find(x=>x.name==='lights_page_mark');
 assert.ok(t);assert.match(t.description,/move in dark/);assert.deepEqual(t.inputSchema.required.sort(),['id','mark']);
});
test('marked dark GO holds the actual orbit aim through zero, then presets without relighting',async()=>{
 const {e,at,frame}=await setup();
 const orbit={...hill,look:[],id:'orbit',tracks:[{fixtures:['301'],effect:'orbit',start:0,duration:30,fadeIn:0,fadeOut:0,params:{brightness:1,speed:.4}}]};
 const dark={...hill,id:'dark',look:[{id:'301',values:{intensity:0,pan:.75,tilt:.15}}]};
 for(const cue of [orbit,dark])await e.command('cue.save',{cue});
 await e.command('page.save',{page:{id:'fade',name:'Fade',cues:[orbit,dark,hill].map(c=>({id:c.id,cue:c.id,mark:true,fade:c===dark?2:0,follow:'manual'}))}});
 const go=entry=>e.command('page.go',{id:'fade',entry});
 const aim=()=>[frame('301').pan,frame('301').tilt];
 await go('orbit');at(.2);const early=aim();at(1);const start=aim();assert.notDeepEqual(start,early);
 await go('dark');
 for(let i=0;i<=60;i++){at(1+i/30);assert.deepEqual(aim(),start);assert.ok(Math.abs(frame('301').intensity-(1-i/60))<1e-6)}
 at(3.1);assert.equal(frame('301').intensity,0);assert.deepEqual(aim(),[.75,.15]);
 at(3.7);assert.equal(frame('301').intensity,0);assert.deepEqual(aim(),[.2,.7]);
 await go('orbit');at(4);await go('dark');at(4.5);await go('hill');
 for(const t of [4.6,6,7]){at(t);assert.deepEqual(aim(),[.2,.7]);assert.equal(frame('301').intensity,1)}
});
