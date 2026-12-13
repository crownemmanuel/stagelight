import test from 'node:test';import assert from 'node:assert/strict';
import {Engine} from '../engine/engine.mjs';
// 2026-12-13: an agent cleared master 3 while Face lights and Back Light up ran from it, and APC40 fader 3 still dimmed them.
// A running cue belongs to a master only while that slot still holds the cue (Engine.unlinkMasters).
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false}});
const rig=()=>{let t=0;const e=new Engine({output:output(),clock:()=>t});return {e,at:x=>{t=x;e.tick()},frame:id=>e.frames.find(f=>f.id===id)}};
const look=(id,entries)=>({id,name:id,duration:30,loop:true,tracks:[],look:entries});
const master=e=>e.runtime().running.find(r=>r.id==='back')?.master;

for(const [how,clear] of [
 ['cleared with masters.assign clear',e=>e.command('masters.assign',{slot:'m3',clear:true})],
 ['given another cue',e=>e.command('masters.assign',{slot:'m3',cue:'other'})],
 ['emptied with masters.save',e=>e.command('masters.save',{slots:e.show.masters.slots.map(m=>m.id==='m3'?(({cue,...rest})=>rest)(m):m)})],
])test(`A master's fader lets go of its running cue once the master is ${how}`,async()=>{
 const {e,at,frame}=rig();await e.command('master.set',{value:1});
 await e.command('cue.save',{cue:look('back',[{id:'401',values:{intensity:1,color:'#ffffff'}}])});await e.command('cue.save',{cue:look('other',[{id:'402',values:{intensity:1}}])});
 await e.command('masters.assign',{slot:'m3',cue:'back',action:'toggle',priority:true});
 await e.command('masters.trigger',{slot:'m3',down:true});at(.1);assert.equal(master(e),'m3');
 await e.command('masters.level',{slot:'m3',level:.5});at(.2);assert.equal(frame('401').intensity,.5,'the fader scales the cue its master started');
 await clear(e);at(.3);
 assert.equal(master(e),undefined,'the running cue no longer belongs to master 3');assert.equal(frame('401').intensity,1,'and plays as programmed');
 await e.command('masters.level',{slot:'m3',level:.2});at(.4);assert.equal(frame('401').intensity,1,'fader 3 no longer dims it');
 await e.command('masters.level',{slot:'m3',level:0});at(.5);assert.ok(e.runtime().running.some(r=>r.id==='back'),'nor releases it');
});

test('Changing only a master\'s action or label keeps its running cue on its fader',async()=>{
 const {e,at,frame}=rig();await e.command('master.set',{value:1});
 await e.command('cue.save',{cue:look('back',[{id:'401',values:{intensity:1}}])});await e.command('masters.assign',{slot:'m3',cue:'back',action:'toggle'});
 await e.command('masters.trigger',{slot:'m3',down:true});await e.command('masters.level',{slot:'m3',level:.5});
 await e.command('masters.assign',{slot:'m3',label:'Backlight',fade:1});at(.1);
 assert.equal(master(e),'m3');assert.equal(frame('401').intensity,.5);
});
