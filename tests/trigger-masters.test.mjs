import test from 'node:test';import assert from 'node:assert/strict';import path from 'node:path';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {routeOSC,triggerSummary} from '../engine/osc-routes.mjs';
// Named triggers can press a master (a hot cue), and recording over a running cue never makes the look revert.
const wait=ms=>new Promise(r=>setTimeout(r,ms));
function rig(){let t=100;const e=new Engine({clock:()=>t});e.advance=s=>{t+=s;e.tick()};return e}
const look=(ids,values)=>ids.map(id=>({id,values}));
const cue=(id,l,extra={})=>({id,name:id[0].toUpperCase()+id.slice(1),duration:30,loop:false,hold:true,tracks:[],look:l,...extra});
const frame=(e,id)=>e.frames.find(f=>f.id===id);
const running=(e,id)=>e.running().find(r=>r.cue.id===id);
test('a trigger presses a go master: every fire restarts its cue, layered, the programmer kept, duplicates ignored',async()=>{
 const e=rig();await e.command('cue.save',{cue:cue('step',look(['402','403'],{intensity:1}),{duration:.55,hold:false})});
 await e.command('masters.assign',{slot:'m10',cue:'step',action:'go',priority:true});
 await e.command('fixture.set',{ids:['405'],values:{intensity:.4}});
 await e.command('trigger.save',{trigger:{id:'goliath-step',name:'goliath.step',command:'masters.trigger',args:{slot:'m10',down:true}}});
 const r=await e.command('trigger.fire',{id:'goliath-step',requestId:'step-1'});assert.equal(r.created.slot,'m10');e.advance(.01);
 assert.equal(running(e,'step').master,'m10');assert.equal(frame(e,'402').intensity,1);assert.ok(e.overrides['405'],'the programmer is untouched');
 const first=running(e,'step').started;e.advance(.3);
 assert.equal((await e.command('trigger.fire',{id:'goliath-step',requestId:'step-1'})).duplicate,true,'a repeated requestId is ignored');assert.equal(running(e,'step').started,first);
 // Fired again 0.3 s later (faster than the operator's 1.5 s footsteps): the cue restarts from the top, once.
 await e.command('trigger.fire',{id:'goliath-step',requestId:'step-2'});e.advance(.01);assert.ok(running(e,'step').started>first);assert.equal(e.running().filter(x=>x.cue.id==='step').length,1);
 // It runs to its end and is gone, then the next fire starts it again.
 e.advance(1);assert.equal(running(e,'step'),undefined);await e.command('trigger.fire',{id:'goliath-step'});e.advance(.01);assert.ok(running(e,'step'));
 assert.equal(triggerSummary(e.show,e.show.triggers.find(t=>t.id==='goliath-step')),'Press master 10 · Step (go)');
 const osc=routeOSC('/stagelight/trigger',['goliath.step','osc-7'],e.show,{});assert.deepEqual(osc,{command:'trigger.fire',args:{id:'goliath-step',requestId:'osc-7'}});
 // Any trigger can be pointed at another master (or another command) by saving it again.
 await e.command('cue.save',{cue:cue('surge',look(['406'],{intensity:1}))});await e.command('masters.assign',{slot:'m12',cue:'surge',action:'go'});
 await e.command('trigger.save',{trigger:{id:'goliath-step',name:'goliath.step',command:'masters.trigger',args:{slot:'m12',down:true}}});await e.command('trigger.fire',{id:'goliath-step'});e.advance(.01);assert.equal(running(e,'surge').master,'m12');
 await assert.rejects(e.command('trigger.save',{trigger:{id:'bad',name:'bad',command:'masters.trigger',args:{slot:'m1'}}}),/down/,'args are checked against masters.trigger');
});
test('a trigger on a flash master is a hit: it never stays held; toggle flips',async()=>{
 const e=rig();await e.command('cue.save',{cue:cue('shield',look(['407'],{intensity:1}))});await e.command('masters.assign',{slot:'m11',cue:'shield',action:'flash'});
 await e.command('trigger.save',{trigger:{id:'shield',name:'goliath.shield',command:'masters.trigger',args:{slot:'m11',down:true}}});
 await e.command('trigger.fire',{id:'shield'});e.advance(.01);assert.ok(running(e,'shield'));await wait(100);await e.command('trigger.fire',{id:'shield'});await wait(100);assert.ok(running(e,'shield'),'a fire during the hold extends it');
 await wait(120);e.advance(.01);assert.equal(running(e,'shield'),undefined,'let go after the hold');assert.equal(e.flashes.has('m11'),false);
 await e.command('masters.assign',{slot:'m11',cue:'shield',action:'toggle'});await e.command('trigger.fire',{id:'shield'});e.advance(.01);assert.ok(running(e,'shield'));await e.command('trigger.fire',{id:'shield'});e.advance(.01);assert.equal(running(e,'shield'),undefined);
});
test('recording a running cue (replace) keeps the look: the running copy takes the new version before the programmer clears',async()=>{
 const e=rig();await e.command('cue.save',{cue:cue('hill',look(['401','402'],{intensity:1,color:'#00ff00'}))});await e.command('cue.save',{cue:cue('lion',look(['403'],{intensity:1,color:'#ffaa00'}))});
 await e.command('cue.play',{id:'hill'});e.advance(.1);await e.command('cue.play',{id:'lion'});e.advance(.1);
 // The operator changes 401's colour in the programmer (Lion never used 401: Hill's green shows there).
 await e.command('fixture.set',{ids:['401'],values:{color:'#ff0000'}});e.advance(.1);const before=JSON.stringify(e.frames);assert.deepEqual(frame(e,'401').color,[1,0,0]);
 await e.command('cue.record',{id:'lion',mode:'replace'});e.advance(.1);
 assert.deepEqual(Object.keys(e.overrides),[],'the programmer is cleared');assert.equal(JSON.stringify(e.frames),before,'and nothing on the rig changes');
 assert.ok(running(e,'lion').cue.look.some(x=>x.id==='401'),'the running copy is the recorded version');assert.ok(running(e,'lion').controls.has('401'));
 e.advance(5);assert.deepEqual(frame(e,'401').color,[1,0,0],'still red, not Hill\'s green');
});
test('recording a cue running under a newer cue keeps the programmer; a master-run cue keeps its master',async()=>{
 const e=rig();await e.command('cue.save',{cue:cue('lion',look(['403'],{intensity:1}))});await e.command('cue.save',{cue:cue('top',look(['404'],{intensity:1}))});
 await e.command('masters.assign',{slot:'m3',cue:'lion',action:'go'});await e.command('masters.trigger',{slot:'m3',down:true});e.advance(.1);await e.command('cue.play',{id:'top'});e.advance(.1);
 await e.command('fixture.set',{ids:['401'],values:{intensity:.7}});e.advance(.1);const before=JSON.stringify(e.frames);
 await e.command('cue.record',{id:'lion',mode:'replace'});e.advance(.1);
 assert.ok(e.overrides['401'],'under a newer cue the changes stay in the programmer');assert.equal(JSON.stringify(e.frames),before);
 const r=running(e,'lion');assert.equal(r.master,'m3');assert.ok(r.cue.look.some(x=>x.id==='401'));
});
test('MCP: trigger.save documents masters.trigger',async()=>{
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit']});let out='';child.stdout.on('data',d=>out+=d);
 child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n');while(!out.includes('\n'))await wait(20);child.kill();
 const t=JSON.parse(out.split('\n')[0]).result.tools.find(x=>x.name==='lights_trigger_save');assert.ok(t.inputSchema.properties.trigger.properties.command.enum.includes('masters.trigger'));assert.match(t.description,/hot cue/);
});
