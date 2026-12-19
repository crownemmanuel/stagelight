import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';
import {Midi} from '../engine/modules/midi.mjs';
import {CONTROLS} from '../engine/controllers/apc40mk2.mjs';

test('viewer resolves show overrides, empty slots, shifted and quick pads offline',async()=>{
 const e=new Engine({keepAwake:false});
 const read=async()=>(await e.command('modules.status',{viewer:true})).viewer;
 assert.equal((await e.command('modules.status')).viewer,undefined);
 await assert.rejects(e.command('modules.status',{viewer:1}));
 await assert.rejects(e.command('controller.save',{id:'apc40mk2',map:{'bank-lock':{do:'go'}}}),/reserved/);
 await e.command('controller.save',{id:'apc40mk2',map:{
  'knob-1':{do:'fixture.intensity',ids:['301']},'shift-pad-1':{do:'fixture.colors',ids:['301','302'],colors:['#aabbcc','#ffffff']},'play':{do:'none'}
 }});
 await e.command('modules.set',{joystick:{enabled:false,buttons:{3:'none',7:'fine'},hat:'none'}});
 await e.command('quick.save',{quick:{id:'viewer',name:'Viewer cue',pad:1,cue:e.show.cues[0].id,action:'flash'}});
 const v=await read(),apc=id=>v.apc.find(c=>c.id===id),joy=id=>v.joystick.find(c=>c.id===id).normal;
 assert.equal(v.apc.length,CONTROLS.length);
 assert.equal(apc('pad-1').normal.text,'Viewer cue');
 assert.match(apc('pad-1').shift.detail,/#aabbcc/);
 assert.ok(apc('pad-2').normal.empty&&apc('play').normal.empty);
 assert.equal(apc('knob-1').normal.text,'Level 301');
 assert.ok(joy('3').empty&&joy('hat').empty&&joy('twist').empty);
 assert.equal(joy('7').text,'Fine speed');
 assert.equal(e.mods?.midi,undefined);
});

test('Bank and Shift+Bank consume both edges, retain arrows and recover lost notes',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const e=new Engine({keepAwake:false}),events={};
 e.show.controllers=[{id:'apc40mk2',map:{'bank-lock':{do:'blackout'},'shift-bank-lock':{do:'go'}}}];
 const m=new Midi(e,{on:(k,f)=>{events[k]=f;return ()=>{}},send(){}});
 m.apc={};t.after(()=>m.close());
 const press=n=>m.input([144,n,127]),release=n=>m.input([128,n,0]);
 const calls=[];e.command=(...args)=>calls.push(args);
 press(103);assert.equal(m.live().viewer,'apc');release(103);assert.equal(m.viewer,null);
 press(98);press(103);release(98);assert.equal(m.live().viewer,'joystick');
 m.input([144,103,0]);assert.equal(m.viewer,null);
 press(98);press(103);t.mock.timers.tick(15001);assert.equal(m.viewer,null);assert.equal(m.shift,false);
 press(103);events.stopped();assert.equal(m.viewer,null);
 assert.ok((await m.command('controller.test',{control:'bank-lock'})).reserved);
 await m.queue;assert.deepEqual(calls,[]);
 press(61);assert.equal(m.bank,1);press(60);assert.equal(m.bank,0);
});

test('MCP exposes optional viewer readback',()=>{
 const r=spawnSync(process.execPath,['mcp/server.mjs'],{input:'{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n',encoding:'utf8',maxBuffer:4000000});
 const tool=JSON.parse(r.stdout).result.tools.find(t=>t.name==='lights_modules_status');
 assert.equal(tool.inputSchema.properties.viewer.type,'boolean');
 assert.ok(!tool.inputSchema.required.includes('viewer'));
});

test('Salvation device captions follow fixture and palette targets without rewriting bindings',async()=>{
 const e=new Engine({keepAwake:false});
 const map={'device-1':{do:'fixture.intensity',ids:['3101']},'device-2':{do:'fixture.intensity',ids:['3102']}};
 for(const n of [3,4,7,8])map['device-'+n]={do:'palette.intensity',palette:n%2?'hog-cto':'hog-ctb',group:n<5?'altar-front-lights':'face-lights'};
 e.show.name='Salvation';e.show.controllers=[{id:'apc40mk2',map}];
 const original=structuredClone(map);
 const labels=async()=> (await e.command('modules.status',{viewer:true})).viewer.apc.filter(c=>Object.hasOwn(map,c.id)).map(c=>c.normal.text);
 assert.deepEqual(await labels(),['Spot Left','Spot Right','Front CTO','Front CTB','Face CTO','Face CTB']);
 assert.deepEqual(map,original);
 map['device-1'].label='Custom';map['device-2'].ids=['301'];map['device-3'].palette='hog-ctb';
 assert.deepEqual((await labels()).slice(0,3),['Custom','Level 301','Front CTB']);
 e.show.name='Other';
 assert.notEqual((await labels())[5],'Face CTB');
});
