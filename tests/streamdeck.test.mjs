import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';
import {Engine} from '../engine/engine.mjs';import {COMMANDS,validateShow} from '../engine/spec.mjs';import {quickColor} from '../public/pad-colors.js';
// Stream Deck module (docs/STREAM-DECK.md): the helper owns the deck, the engine puts the quick cues on its keys.
process.env.LIGHTS_IO_BIN=path.resolve('tests/fixtures/fake-io.mjs');
const output=()=>({armed:false,send(){},status(){return {armed:this.armed,packets:0,interfaces:[]}},async arm(){this.armed=true},close(){this.armed=false},async check(){return {ok:true,steps:[]}}});
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=2000)=>{const t0=Date.now();while(!fn()){if(Date.now()-t0>ms)throw Error('timed out');await wait(10)}};
const look=(id,f)=>({id,name:id,duration:30,loop:true,tracks:[],look:[{id:f,values:{intensity:1}}]});
const running=e=>e.running().map(l=>l.cue.id).sort();
// Every streamdeck.keys the engine sends, newest last.
const spy=e=>{const sent=[],io=e.mods.io,send=io.send.bind(io);io.send=m=>{if(m.op?.startsWith('streamdeck'))sent.push(m);send(m)};return sent};
const press=(e,key,down)=>e.mods.io.receive(JSON.stringify({ev:'streamdeck.key',key,down}));
const setup=async e=>{for(const [id,f] of [['fog','301'],['low','401']])await e.command('cue.save',{cue:look(id,f)});
 await e.command('quick.save',{quick:{id:'q-vfog-flash',cue:'fog',name:'Fog flash',action:'flash',pad:1}});
 await e.command('quick.save',{quick:{id:'q-lowfog',cue:'low',name:'Low fog on/off',action:'toggle',pad:2,color:'#4c88ff'}})};

test('Stream Deck module: off by default, MCP schema and readback, modules.set saves it in the show',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});assert.equal(e.mods,null);
 assert.deepEqual((await e.command('modules.status')).streamdeck,{enabled:false,brightness:70,connected:null});
 assert.match(COMMANDS['modules.set'].description,/streamdeck/);assert.match(COMMANDS['modules.status'].description,/streamdeck/,'read back with lights_modules_status');
 await assert.rejects(e.command('modules.set',{streamdeck:{enabled:true,brightness:150}}));
 await e.command('modules.set',{streamdeck:{enabled:true,brightness:40}});assert.equal(e.show.settings.modules.streamdeck.brightness,40);validateShow(e.show);
 await until(()=>e.mods.streamdeck.deck);
 const st=(await e.command('modules.status')).streamdeck;assert.equal(st.connected.model,'Stream Deck MK.2');assert.equal(st.connected.keys,15);assert.equal(st.brightness,40);
 assert.deepEqual(e.runtime().streamdeck,{model:'Stream Deck MK.2',keys:15});
 assert.ok(e.mods.checks().some(c=>c.id==='streamdeck'&&c.state==='pass'));
 await e.command('modules.set',{streamdeck:{enabled:false}});assert.equal(e.mods,null,'all modules off stops the helper');assert.equal(e.runtime().streamdeck,undefined);
});

test('Quick cues appear on the keys by themselves, dim when off and full when on; keys fire them',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});await setup(e);
 await e.command('modules.set',{streamdeck:{enabled:true}});const sent=spy(e),d=e.mods.streamdeck;await until(()=>d.deck);await until(()=>sent.some(m=>m.op==='streamdeck.keys'));
 const last=()=>sent.filter(m=>m.op==='streamdeck.keys').at(-1).keys;
 assert.equal(last().length,15,'every key of the deck is described');
 assert.deepEqual(last().slice(0,3),[{key:0,label:'Fog flash',color:quickColor({pad:1}),state:'off'},{key:1,label:'Low fog on/off',color:'#4c88ff',state:'off'},{key:2,state:'empty'}]);
 // Toggle: a press starts it, a let-go does nothing, the next press releases it.
 press(e,1,true);press(e,1,false);await d.queue;assert.deepEqual(running(e),['low']);assert.equal(last()[1].state,'on','full when on');
 press(e,1,true);press(e,1,false);await d.queue;assert.deepEqual(running(e),[]);assert.equal(last()[1].state,'off');
 // Flash: on while held, off at let-go.
 press(e,0,true);await d.queue;assert.deepEqual(running(e),['fog']);assert.equal(last()[0].state,'held');
 press(e,0,false);await d.queue;assert.deepEqual(running(e),[]);assert.equal(last()[0].state,'off');
 // An empty key does nothing; a newly saved quick cue shows up without any set-up.
 press(e,4,true);press(e,4,false);await d.queue;assert.deepEqual(running(e),[]);assert.equal(d.lastKey.pad,5);
 await e.command('quick.save',{quick:{id:'q-new',cue:'fog',name:'New',action:'toggle',pad:5}});assert.equal(last()[4].label,'New');
 const n=sent.length;await e.command('selection.set',{ids:['301']});assert.equal(sent.length,n,'nothing is sent when no key changed');
 await e.command('quick.save',{quick:{id:'q-far',cue:'fog',action:'toggle',pad:30}});assert.deepEqual((await e.command('modules.status')).streamdeck.offDeck,['q-far'],'pads past the last key are reported');
});

test('A flash held when the deck goes away is let go',async t=>{
 const e=new Engine({output:output()});t.after(async()=>{await e.mods?.close();e.mods=null});await setup(e);
 await e.command('modules.set',{streamdeck:{enabled:true}});const d=e.mods.streamdeck;await until(()=>d.deck);
 press(e,0,true);await d.queue;assert.deepEqual(running(e),['fog']);
 e.mods.io.receive(JSON.stringify({ev:'streamdeck',connected:false}));await d.queue;assert.deepEqual(running(e),[],'no flash stays on');assert.equal(d.deck,null);
 e.mods.io.receive(JSON.stringify({ev:'streamdeck',unsupported:true,product:0x84,name:'Stream Deck +'}));assert.equal((await e.command('modules.status')).streamdeck.unsupported.name,'Stream Deck +');
});
