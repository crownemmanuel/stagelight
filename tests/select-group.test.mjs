import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {validateShow} from '../engine/spec.mjs';
// A controller button can quick-select any group (select.group): the desk selection, so the device knobs work on it.
process.env.LIGHTS_IO_BIN=path.resolve('tests/fixtures/fake-io.mjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=3000)=>{const t0=Date.now();while(!fn()){if(Date.now()-t0>ms)throw Error('timed out');await wait(10)}};
const press=async(e,note)=>{e.mods.midi.input([0x90,note,127]);e.mods.midi.input([0x80,note,127]);await e.mods.midi.queue};
test('select.group: a button selects its group like a click on the desk, lights while selected, and the knobs then follow',async()=>{
 const e=new Engine({keepAwake:false});try{
  await e.command('modules.set',{midi:{enabled:true}});await until(()=>e.mods?.midi?.apc);
  await e.command('controller.save',{id:'apc40mk2',map:{user:{do:'select.group',group:'audience'}}});
  const io=e.mods.io,sent=[];const send=io.send.bind(io);io.send=m=>{sent.push(m);send(m)};
  await press(e,89);// the User button
  const aud=e.show.groups.find(g=>g.id==='audience');assert.equal(e.selection.group,'audience');assert.deepEqual(e.selection.ids,aud.fixtures);
  e.mods.changed();assert.ok(sent.some(m=>m.op==='midi.send'&&m.bytes.join()==='144,89,1'),'its LED is lit while audience is the selection');
  // Device knob 1 (intensity) now works on the audience heads.
  e.mods.midi.input([0xB0,0x10,127]);e.mods.midi.input([0xB0,0x10,0]);e.mods.midi.input([0xB0,0x10,64]);await e.mods.midi.queue;
  assert.ok(aud.fixtures.every(id=>e.overrides[id]?.intensity>0),'device knob 1 sets the selected group');
  // Select something else on the desk: the LED goes out. Any group can be chosen instead.
  sent.length=0;await e.command('selection.group',{group:'backlights'});assert.ok(sent.some(m=>m.op==='midi.send'&&m.bytes.join()==='128,89,0'));
  await e.command('controller.save',{id:'apc40mk2',map:{user:{do:'select.group',group:'rogues'}}});await press(e,89);assert.equal(e.selection.group,'rogues');
  const st=await e.command('midi.status');assert.deepEqual(st.profile.map.user,{do:'select.group',group:'rogues'});
  await assert.rejects(e.command('controller.save',{id:'apc40mk2',map:{user:{do:'select.group',group:'nope'}}}),/Unknown group nope/);
  await assert.rejects(e.command('controller.save',{id:'apc40mk2',map:{user:{do:'select.group'}}}),/needs a group|Unknown group/);
  assert.throws(()=>validateShow({...e.show,controllers:[{id:'apc40mk2',model:'apc40mk2',map:{user:{do:'select.group'}}}]}),/needs a group/);
 }finally{await e.close()}
});
test('MCP: controller.save lists select.group and its group field',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await wait(20);child.kill();
 const t=JSON.parse(out.split('\n')[0]).result.tools.find(x=>x.name==='lights_controller_save'),act=t.inputSchema.properties.map.additionalProperties;
 assert.ok(act.properties.do.enum.includes('select.group'));assert.ok(act.properties.group);assert.match(t.description,/quick-select/);
});
