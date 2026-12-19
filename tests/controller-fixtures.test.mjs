import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {validateShow} from '../engine/spec.mjs';
process.env.LIGHTS_IO_BIN=path.resolve('tests/fixtures/fake-io.mjs');
const wait=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(fn,ms=3000)=>{const t0=Date.now();while(!fn()){if(Date.now()-t0>ms)throw Error('timed out');await wait(10)}};
import {nearestWheel,hexRGB} from '../public/fixture-colors.js';
const ids=['3101','3102'],colors=['#ffffff','#70bfff','#ff8000','#ff0000','#00ffff','#00ff00'];
test('fixed knobs and synchronized wheel steps preserve selection, intensity and aim',async()=>{
 const e=new Engine({keepAwake:false});try{
  await e.command('modules.set',{midi:{enabled:true}});await until(()=>e.mods?.midi?.apc);
  const m=e.mods.midi,save=map=>e.command('controller.save',{id:'apc40mk2',map});
  await assert.rejects(save({master:{do:'fixture.colors',ids}}),/needs colors/);
  await assert.rejects(save({'device-1':{do:'fixture.intensity',ids:['bogus']}}),/patched/);
  const master={do:'fixture.colors',ids,colors};
  await save({'device-1':{do:'fixture.intensity',ids:['3101']},'device-2':{do:'fixture.intensity',ids:['3102']},master});
  validateShow(e.show);
  await e.command('selection.group',{group:'rogues'});
  await e.command('fixture.set',{ids,values:{pan:.4,intensity:0}});
  for(const cc of [16,17])for(const v of [0,cc===16?32:96])m.input([176,cc,v]);
  await m.queue;
  for(const i of [0,1,2,3,4,5,0]){
   for(const msg of [[144,80,127],[144,80,127],[128,80,0]])m.input(msg);
   await m.queue;
   assert.equal(nearestWheel('mh7',hexRGB(colors[i])).value,[0,63,85,12,96,33][i]);
   for(const id of ids)assert.deepEqual(e.overrides[id],{pan:.4,intensity:id==='3101'?.252:.7559,color:colors[i]});
  }
  await save({master:{...master,toggle:true}});
  for(const [i,st] of [144,128,144,128].entries()){
   m.input([st,80,127]);await m.queue;
   assert.equal((await e.command('midi.status')).cycles.master.color,colors[i]);
  }
  assert.equal(e.selection.group,'rogues');assert.deepEqual(Object.keys(e.overrides),ids);
 }finally{await e.close()}
});
test('MCP: controller.save lists fixture.colors, fixture.intensity and their parameters',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await wait(20);child.kill();
 const t=JSON.parse(out.split('\n')[0]).result.tools.find(x=>x.name==='lights_controller_save'),act=t.inputSchema.properties.map.additionalProperties;
 assert.ok(act.properties.do.enum.includes('fixture.colors'));assert.ok(act.properties.colors&&act.properties.ids&&act.properties.toggle);assert.match(t.description,/fixture.intensity/);
});
test('palette intensity picks up a fixed group, using saved profile colors and preserving other fixtures',async()=>{
 const e=new Engine({keepAwake:false});try{
  await e.command('modules.set',{midi:{enabled:true}});await until(()=>e.mods?.midi?.apc);
  const m=e.mods.midi,group='backlights',ids=e.show.groups.find(g=>g.id===group).fixtures;
  for(const p of [{id:'warm',color:'#ffcdb4',profiles:[{profile:'colorado',color:'#ffcd5e',white:0}]},{id:'cool',color:'#fffffe',amber:0,mint:.396}])await e.command('palette.save',{...p,name:p.id});
  const action=palette=>({do:'palette.intensity',palette,group});
  await assert.rejects(e.command('controller.save',{id:'apc40mk2',map:{'device-3':action('missing')}}),/saved palette/);
  await e.command('controller.save',{id:'apc40mk2',map:{'device-3':action('warm'),'device-4':action('cool')}});
  await e.command('fixture.set',{ids,values:{intensity:0}});
  const turn=async(cc,v)=>{m.input([176,cc,v]);await m.queue};
  await turn(18,0);await turn(18,64);await turn(19,127);
  for(const id of ids)assert.deepEqual(e.overrides[id],{intensity:.5039,color:'#ffcd5e',white:0,amber:0,mint:0});
  await turn(19,32);for(const id of ids){assert.equal(e.overrides[id].intensity,.252);assert.equal(e.overrides[id].color,'#fffffe')}
  assert.deepEqual(Object.keys(e.overrides).sort(),[...ids].sort());
 }finally{await e.close()}
});
test('APC map labels, pickup feedback and immediate right spot after restart',async()=>{
 const e=new Engine({keepAwake:false});try{
  await e.command('modules.set',{midi:{enabled:true}});await until(()=>e.mods?.midi?.apc);
  const m=e.mods.midi,save=pickup=>e.command('controller.save',{id:'apc40mk2',map:{'device-2':{do:'fixture.intensity',ids:['3102'],label:'Right Spot',pickup}}});
  await save(true);m.input([176,17,90]);await m.queue;
  assert.equal(e.overrides['3102'],undefined);
  const read=async()=>(await e.command('modules.status',{viewer:true})).viewer.apc.find(c=>c.id==='device-2').normal;
  assert.equal((await read()).text,'Right Spot');assert.match((await read()).detail,/Match 0%/);
  assert.equal((await e.command('midi.status')).levels['device-2'].engaged,false);
  await save(false);m.input([176,17,91]);await m.queue;
  assert.equal(e.overrides['3102'].intensity,.7165);assert.equal(e.overrides['3101'],undefined);
  assert.equal((await e.command('midi.status')).levels['device-2'].engaged,true);
  assert.match((await read()).detail,/immediate/);
 }finally{await e.close()}
});
test('Device 4 responds at 127, respects individual manual colors and resumes switching after clear',async()=>{
 const e=new Engine({keepAwake:false});try{
  await e.command('modules.set',{midi:{enabled:true}});await until(()=>e.mods?.midi?.apc);
  const m=e.mods.midi,group='backlights',[first,second]=e.show.groups.find(g=>g.id===group).fixtures;
  for(const [id,color] of [['cto','#ffcd5e'],['ctb','#fffffe']])await e.command('palette.save',{id,name:id,color});
  const action=palette=>({do:'palette.intensity',palette,group,pickup:false});
  await e.command('controller.save',{id:'apc40mk2',map:{'device-3':action('cto'),'device-4':action('ctb'),'device-2':{do:'fixture.intensity',ids:['3102'],pickup:false}}});
  const turn=async(cc,v)=>{m.input([176,cc,v]);await m.queue};
  await e.command('fixture.set',{ids:[first],values:{color:'#ff00aa',white:.3}});
  await turn(19,127);
  assert.deepEqual(e.overrides[first],{color:'#ff00aa',white:.3,intensity:1});
  assert.equal(e.overrides[second].color,'#fffffe');
  await turn(18,64);assert.equal(e.overrides[first].color,'#ff00aa');assert.equal(e.overrides[second].color,'#ffcd5e');
  await e.command('fixture.clear',{ids:[first]});
  await e.command('palette.apply',{id:'cto',ids:[second]});
  await turn(19,124);
  assert.equal(e.overrides[first].color,'#fffffe');assert.equal(e.overrides[second].color,'#ffcd5e');
  await e.command('fixture.set',{ids:['3102'],values:{color:'#00ff00',pan:.55,focus:.42}});
  await turn(17,92);assert.deepEqual(e.overrides['3102'],{color:'#00ff00',pan:.55,focus:.42,intensity:.7244});
  await assert.rejects(e.command('palette.apply',{id:'cto',ids:[first],keepManualColor:true}),/requires intensity/);
 }finally{await e.close()}
});
