import test from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs';import os from 'node:os';import path from 'node:path';import http from 'node:http';import {spawn} from 'node:child_process';
import {Engine} from '../engine/engine.mjs';import {routeOSC} from '../engine/osc-routes.mjs';import {briefRuntime} from '../mcp/brief.mjs';import {COMMANDS,SHOW_EDITS} from '../engine/spec.mjs';
// Never the live console: every engine here gets a stand-in output that is never armed and counts any arm attempt or
// any frame handed over while armed (the engine hands every tick's frame to the output, which drops it while disarmed,
// like the real one); the last test fails if either happened. Nothing in this file opens an Art-Net, OSC, peer or StageNet socket.
const outputs=[];
const standIn=()=>{const o={armed:false,arms:0,sends:0,send(){if(o.armed)o.sends++},status(){return {armed:false,packets:0}},close(){},retarget(){},async check(){return {steps:[]}},async arm(){o.arms++;throw Error('A test must never arm output')}};outputs.push(o);return o};
const seed=fs.readFileSync(new URL('../data/show.json',import.meta.url),'utf8');
const dirs=[];const fresh=(dir)=>{if(!dir){dir=fs.mkdtempSync(path.join(os.tmpdir(),'takeover-'));fs.writeFileSync(path.join(dir,'show.json'),seed);dirs.push(dir)}return {e:new Engine({dataDir:dir,output:standIn()}),dir}};
const osc={origin:{kind:'osc',ip:'172.16.10.5'}},agent=s=>({origin:{kind:'agent',session:s}}),isTakeover=e=>e.blocked?.code==='takeover';
test.after(()=>{for(const d of dirs)fs.rmSync(d,{recursive:true,force:true})});

test('one press turns it on, it is kept on across a restart, and only the desk turns it off',async()=>{
 const {e,dir}=fresh();assert.equal(e.runtime().takeover.on,false);
 const r=await e.command('takeover.set',{on:true});assert.equal(r.takeover.on,true);assert.equal(r.takeover.ignored,0);
 assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'manual-takeover.json'),'utf8')).on,true,'saved per computer');
 assert.equal(JSON.parse(fs.readFileSync(path.join(dir,'show.json'),'utf8')).takeover,undefined,'never in the show');
 const again=fresh(dir).e;assert.equal(again.runtime().takeover.on,true,'still on after a restart');
 await assert.rejects(again.command('takeover.set',{on:false},agent('mcp-x')),e=>isTakeover(e)&&/Only the operator/.test(e.message));
 await assert.rejects(again.command('takeover.set',{on:false},osc),/Only the operator/);
 await assert.rejects(again.command('takeover.set',{on:false},{remote:{ip:'172.16.10.9'}}),/Only the operator/);
 assert.equal(again.runtime().takeover.on,true);
 await again.command('takeover.set',{on:false});assert.equal(again.runtime().takeover.on,false,'the desk turns it off');
 // Turning it on only restricts, so an agent or LiveStage may do it.
 await again.command('takeover.set',{on:true},osc);assert.equal(again.runtime().takeover.on,true);
 assert.ok(!SHOW_EDITS.has('takeover.set'),'works under the performance lock');
 await e.close?.();await again.close?.();
});

test('while on, outside commands that change the show are counted, logged and ignored; reads and the operator still work',async()=>{
 const {e}=fresh(),page=e.show.pages[0];await e.command('takeover.set',{on:true});
 await assert.rejects(e.command('page.go',{id:page.id,entry:page.cues[1].id},osc),e=>isTakeover(e)&&/GO .*cue 2/.test(e.message));
 assert.equal(e.stack,null,'the GO from LiveStage did nothing');
 let t=e.runtime().takeover;assert.equal(t.ignored,1);assert.match(t.last.what,/^GO .* · cue 2/);assert.equal(t.last.from,'172.16.10.5');
 assert.ok(e.logs.some(l=>/Ignored \(manual takeover\): GO/.test(l.message)),'logged');
 // Reads, status and agent hello still answer.
 assert.ok((await e.command('status',{},osc)).runtime);await e.command('agent.hello',{session:'mcp-1',client:'Claude Code'},agent('mcp-1'));
 await assert.rejects(e.command('fixture.set',{ids:['401'],values:{intensity:1}},agent('mcp-1')),isTakeover);
 assert.equal(e.runtime().takeover.last.from,'Claude Code');assert.equal(e.overrides['401'],undefined);
 await assert.rejects(e.command('blackout.set',{enabled:true},{remote:{ip:'172.16.10.9'}}),isTakeover);assert.equal(e.blackout,false);
 await assert.rejects(e.command('masters.trigger',{slot:'m1',down:true},{origin:{kind:'assistant'}}),isTakeover);
 assert.equal(e.runtime().takeover.ignored,4);assert.equal(e.runtime().takeover.last.from,'the assistant');
 // The operator's own desk (and APC40, joystick, sound: no origin) keeps working.
 await e.command('page.go',{id:page.id});assert.equal(e.stack.page,page.id);
 await e.command('fixture.set',{ids:['401'],values:{intensity:.5}});assert.equal(e.overrides['401'].intensity,.5);
 await e.close?.();
});

test('following remote commands again takes new commands as usual and replays nothing that was ignored',async()=>{
 const {e}=fresh(),page=e.show.pages[0];await e.command('takeover.set',{on:true});
 await assert.rejects(e.command('page.go',{id:page.id},osc),isTakeover);await assert.rejects(e.command('blackout.set',{enabled:true},osc),isTakeover);
 await e.command('takeover.set',{on:false});assert.equal(e.stack,null,'no GO replayed');assert.equal(e.blackout,false,'no blackout replayed');
 await e.command('page.go',{id:page.id},osc);assert.equal(e.stack.page,page.id,'LiveStage is followed again');
 await e.command('takeover.set',{on:true});assert.equal(e.runtime().takeover.ignored,0,'the count starts again');
 await e.close?.();
});

test('OSC hello reports the takeover; ping and catalog still answer; another StageLight cannot take output',async()=>{
 const {e}=fresh(),rt=on=>({stack:null,output:{armed:false},revision:3,takeover:on});
 assert.equal(routeOSC('/stagelight/ping',[],e.show,rt(true)).reply[1][6],1);assert.equal(routeOSC('/stagelight/ping',[],e.show,rt(false)).reply[1][6],0);
 assert.ok(routeOSC('/stagelight/catalog',[],e.show,rt(true)).replies.length>2);
 await e.command('takeover.set',{on:true});
 await assert.rejects(e.yieldOutput({name:'Booth Mac',ip:'172.16.10.7'}),/Manual takeover is on here/);
 assert.equal(e.runtime().takeover.last.from,'Booth Mac');
 await e.close?.();
});

test('MCP exposes lights_takeover_set, names itself as an agent, and the brief runtime shows the takeover',async()=>{
 assert.ok(COMMANDS['takeover.set'].mutates&&!COMMANDS['takeover.set'].internal);
 assert.deepEqual(briefRuntime({frames:[],takeover:{on:true,ignored:2}}).takeover,{on:true,ignored:2});assert.equal(briefRuntime({frames:[],takeover:{on:false}}).takeover,undefined);
 // A stand-in engine HTTP server records what MCP sends: no real engine, no console.
 let seen=null;const server=http.createServer((req,res)=>{let b='';req.on('data',c=>b+=c);req.on('end',()=>{res.setHeader('content-type','application/json');
  if(req.url==='/api/session')return res.end(JSON.stringify({token:'t'}));seen={agent:req.headers['x-stagelight-agent'],body:JSON.parse(b)};res.end(JSON.stringify({ok:true}))})});
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 const child=spawn(process.execPath,[path.resolve('mcp/server.mjs')],{stdio:['pipe','pipe','inherit'],env:{...process.env,LIGHTS_URL:`http://127.0.0.1:${server.address().port}`}});let out='';child.stdout.on('data',d=>out+=d);
 const call=(id,method,params)=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n');
 call(1,'tools/list');call(2,'tools/call',{name:'lights_takeover_set',arguments:{on:true}});
 while(out.split('\n').filter(Boolean).length<2)await new Promise(r=>setTimeout(r,20));child.kill();server.close();
 const [list]=out.split('\n').filter(Boolean).map(l=>JSON.parse(l)),tool=list.result.tools.find(t=>t.name==='lights_takeover_set');
 assert.ok(tool);assert.equal(tool.annotations.readOnlyHint,false);
 assert.match(seen.agent,/^mcp-/,'MCP commands carry x-stagelight-agent, so Manual takeover ignores them');assert.deepEqual(seen.body,{command:'takeover.set',args:{on:true}});
});

test('no test in this file armed output or sent anything toward a console',()=>{
 assert.ok(outputs.length>=5);for(const o of outputs){assert.equal(o.arms,0);assert.equal(o.sends,0);assert.equal(o.armed,false)}
});
